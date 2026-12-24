# CLI reference

Run the committed, zero-dependency bundle with plain `node`:

```
node scripts/leboncoin.mjs <command> [options]
```

Global options (any command): `--annonces-dir <dir>` (default `./annonces`),
`--json` (machine-readable stdout), `-h`/`--help`, `-v`/`--version`.

A flag the command does not support, an extra argument, a value that is not what the flag takes
(`--port abc`) or two flags that contradict each other (`scrape --search-only --with-details`)
stop the command with exit 1 **before it does anything**.

Browser options (every live command): `--browser <chrome|brave|chromium|opera>` and
`--chrome-path <bin>` pick the browser whose session is used — **remembered** in
`~/.lbc-scraper/browser` for later runs (also `$LBC_BROWSER`, `$CHROME_PATH`). Each browser
gets its own **fresh, isolated** scraper profile (`~/.lbc-scraper/profile` for Chrome,
`profile-brave`…), created once and reused as-is: reads (`scrape`, `comparables`) work in it
without any login, on any browser (e.g. Chrome); writes need it logged in once by hand (`login`
waits for you in that window), which gives it its own session, independent of your real
browser. `--reset-profile` deletes and re-creates it. `--copy-profile` (opt-in) seeds a *new*
profile from the real browser profile instead — it prints a warning: two browsers then share the
same Leboncoin session tokens and Leboncoin may log your real browser out. `--port <n>` reuses a
browser already listening for CDP. Every live command first applies `~/.lbc-scraper/site.json` (site-drift
overrides, see `deposit-form-mapping.md`).

**Account actions** (publish, edit, delete, renew, mark-sold, deactivate, reactivate) are done by
default by computer use in the user's own, already logged-in browser: `cu-sheet <slug> --action
<a>` → `open <slug> --real --action <a>` → the agent acts → `record`. That needs no scraper
profile and no login anywhere else. The CDP write commands (`publish`, `delete`, `edit`, …) are
the advanced alternative: they need the isolated scraper profile logged in once (`login`).

## `doctor [<slug>]`  *(CDP, read-only)*
Health check against the live site: `login` (session recognised), `search` (results found, and
from which source — `next-data` / `json-script` / `network` / `dom-links`), `ad-detail`, and
`deposit` (walks the wizard like `publish`, stops on the final review **without submitting**;
without a slug it uses a throw-away probe annonce and stops at the photo step). Writes
`~/.lbc-scraper/doctor-report.json` with per-field resolution (`selector` / `semantic` /
`unresolved` / `not-reached`) and the steps seen.
- `--query <q>` — search used by the search/ad checks (default `iphone`); `--out <path>`.
- Exit 0 when every check passes; 2 otherwise.

## `login` (alias `auth`)  *(CDP)*
Open the account page and **actively verify** the session — a PASSIVE in-page probe (account/logout
DOM markers + visible text + URL-not-on-login; never a synthetic authenticated XHR). Saves a
login-state screenshot (`~/.lbc-scraper/auth-state.png` by default) to Read.
- `--cookies-file <path>` — attach cookies from an exported `cookies.json` (a bare array or
  `{ cookies: [...] }`) via CDP `Network.setCookie`, scoped to `.leboncoin.fr`. **Best-effort
  escape hatch only**: always re-verified afterwards, and the result reflects the *probe*, not the
  set-count — DataDome device-binding + server-side token validation usually defeat injected
  cookies, so a manual login in the scraper window remains the reliable path.
- `--out <path>` — where to write the screenshot.
- `--reset-profile` — delete and re-create the scraper profile (fresh, or copied with `--copy-profile`).
- `--copy-profile` — opt-in: seed a new scraper profile from the real browser profile (may log the
  real browser out of Leboncoin; prefer logging in once by hand).
- `--timeout-login <ms>` — how long to wait/poll while you log in manually (default 300000 = 5 min).
- Exit 0 if confirmed logged-in; 2 if still logged-out after the timeout.

## `new <slug>`
Scaffold `annonces/<slug>/annonce.md` (draft) + `photos/`.
- `--title "<t>"`, `--category "<c>"` — prefill those fields.
- `--notes "<texte libre>"` — seed the description body with the user's rough notes (else a placeholder).
- `--price <n>`, `--zipcode <cp>`, `--condition "<c>"` — prefill structured fields. A price is
  read whole (`650`, `"259 000"`, `"259 000 €"`, `"1.250,50"`) or refused (`259k`).
- `--address "<number street, zip city>"` — the full street address the deposit form asks for
  (private, never shown on the ad). Only what the user gave; never invent it.
- `--attributes "brand=Apple,model=MacBook Air M1"` — comma-separated `k=v` pairs into `attributes`
  (anything else is refused; a value holding a comma goes in `annonce.md`).
- `--force` — overwrite an existing annonce.md.
- Exit 0 on success; 1 if it already exists (without `--force`) or the slug is invalid.

## `comparables <slug>`  *(CDP, read-only)*
Scrape similar live listings into the folder for grounding.
- `--query "<q>"` / `-q` — raw Leboncoin query or full URL. If omitted, built from the
  annonce's `title` + `zipcode`.
- `--max-pages <n>` — pages to scrape (default 1).
- `--with-details` / `-d` — also fetch each ad's detail page.
- `--browser <brave|chrome|opera|chromium>` / `-b`, `--chrome-path <p>`, `--port <n>` / `-p`,
  `--copy-profile`, `--reset-profile`. No login needed.
- Writes `comparables.json` and `comparables.md`. `--json` prints
  `{count,jsonPath,mdPath,complete,failed[]}`. An ad whose details could not be read keeps its
  search data.
- Exit 2 when a page or an ad could not be read (`complete: false`; both files hold what was read).

### `comparables <slug> --own-browser` / `--import <file.json>`  *(pure, no browser launched)*
The same grounding, done in the user's own browser (e.g. with Claude in Chrome).
- `--own-browser [--query "<q>"]` — prints the exact steps: `tabs_create_mcp` → `navigate` to
  the search URL (same query building as above) → `javascript_tool` with a one-line snippet →
  `get_page_text` → save the JSON after the `---` header line to
  `annonces/<slug>/comparables-browser.json` → `--import` → close the tab. The snippet finds the
  ad list in `__NEXT_DATA__` by shape, keeps the first 40 ads
  (`{"total":n,"ads":[{list_id,subject,url,price,index_date,location,attributes}…]}`, noisy
  attributes such as `profile_*`, `is_*`, `*_id` dropped), **replaces the page** with
  `<pre id="lbc-export">JSON</pre>` and returns only `OK <n> ads, <m> chars — read it with
  get_page_text` (or `NO_NEXT_DATA` / `NO_ADS`): `javascript_tool` truncates its return value at
  ~1,000 chars, `get_page_text` does not. Reload the URL to see the page again. `--json` prints
  `{slug,url,snippet,save_to,import}`.
- `--import <file.json>` — builds `comparables.json` + `comparables.md` from that file (the
  exported JSON, the same with the `get_page_text` header still on top, the same as a JSON
  string, or a page's whole `__NEXT_DATA__`). Exit 1 with a clear message on anything else (no
  ad list, not JSON, `NO_ADS` / `NO_NEXT_DATA`). `--json` prints `{count,jsonPath,mdPath}`.

## `validate <slug>`
Structural gate (pure, no CDP). Checks: title (≥5), category, price (>0), zipcode
(`\d{5}`), ≥1 photo in `photos/`, every photo to upload is a readable file that stays inside the
listing folder once its links are followed, non-placeholder description
(≥20 chars), `status: draft`. Warns (never fails) on a long title/description, too many
photos, and a missing `address` (the deposit form needs a full street address: ask the user).
Descriptions with `[À COMPLÉTER]`, `[TODO]` or `[TBD]`, including annotated markers, fail
validation. Publish and edit also refuse unfinished descriptions before connecting.
- `--json` prints `{ok, slug, issues[], warnings[]}`.
- **Exit 0 if valid, non-zero if not** — gate publishing on this.

## `inspect <slug>`  *(CDP, read-only)*
Open the live deposit form and enumerate the controls of the wizard's **first step** into
`annonces/<slug>/form-map.json` (`{ steps: [FormMap] }`: label + surrounding labels, name / id /
data-qa-id / react-hook-form name, type, value, options, **`required` + `requiredSource`**), plus
`initial.png` + `initial.html`. **Types and submits nothing**, so the later steps (photos,
attributes, review) stay hidden — `publish --diagnostic` walks them all.
- `--json` returns the `FormMap` (`{ url, step, fields: FieldDescriptor[] }`).
- Exit 0; 2 if `login-required`.

## `publish <slug>`  *(advanced, CDP, write)*
Drive the deposit **wizard** step by step: fill each step by field meaning, pick the category
card, upload photos, click « Continuer », and **stop on the final review** (recognised by its
content, never clicked past). Writes `annonces/<slug>/`: `publish-preview.png` (Read it),
`form-map.json` (`{ steps: [...] }` — every control per step, required + why, options, and the
`fills` made), and `push-readiness.json` (`{ ready, checks[], blockers[], handoff }`, incl.
`final-step` — **Read it first**). Then:
- **default (semi-auto)**: wait for the user to review the final step and submit it: up to 15 min
  (`--timeout-submit`), or until the tab is closed. Run it in the background, or with a short
  timeout, when nobody is at the browser.
- `--diagnostic` — walk + screenshot + save the HTML (`publish-preview.html`) + print the field
  report; **never submits**. `--json` returns the `FillReport` (`{ fields, missing, warnings,
  wizard: { stop, steps }, uploadedPhotos, expectedPhotos, formMapSteps }`).
- `--strict` — refuse to submit while anything is in `missing[]`.
- `--shots` — into `annonces/<slug>/shots/`: `00-initial.png`, `step-NN.png` (one per wizard
  step), `20-prefilled.png`, element crops (`elem-price/photos/submit.png`), and — on success —
  `30-confirmation.png`. The confirmation shot is captured whenever screenshots are on.
- `--no-screenshot` — skip all captures.
- `--yes` — submit, **only** when the wizard stopped on the recognised final step (else
  `reason: "form-error"`) and the form shows the price of `annonce.md`; still pauses for a
  captcha; detects a form error.
  Real estate also requires a ready form, no missing values and a fresh check of the
  « Vos coordonnées » heading and « En validant la diffusion de mon annonce… » footer.
- `--dry-run` — check the annonce, the photos and the session, read the form's first step and
  print what would be filled: no click, nothing typed or uploaded, no file written. The next steps
  need clicks: `--diagnostic` walks them.
- `--timeout-submit <ms>` — max wait for the published ad to appear (default 900000 = 15 min).
- **Legal exemption**: when the form holds « Non soumis au DPE » (Leboncoin prefills it) and
  `annonce.md` does not say so, the wizard stops there (`wizard.stop: "stuck"`), on `publish` and
  on `edit`. The same goes for a DPE or GES grade that differs from `annonce.md`.
- On success: writes `leboncoin_id`/`leboncoin_url`/`published_at`, `status: published`. Success is
  the page of a new ad that carries our title (or says « votre annonce est en ligne »), or the
  confirmation page. When that page does not say which ad is ours, no id is written: run `record`.
- The result carries `missing[]` (blocking: required fields empty in the annonce, unresolved on
  the form, or where the wizard stopped) and `report.warnings[]` (non-blocking: guessed
  category, attributes with no matching field). In non-JSON mode the CLI prints
  `leboncoin: ask the user about → …` and `leboncoin: note → …`.
- **Computer-use handoff**: when the run ends with `reason` `incomplete`, `form-error` or
  `not-published` (wizard stuck / stopped early, photos not uploaded, required fields
  unresolved, form rejected, or nobody submitted before the timeout), it writes
  `annonces/<slug>/handoff.json` — `{ reason, error?, wizard_stop, step: { index, title },
  missing: [{ field, required, value, note? }], blockers[], remaining_photos[], preview_png,
  cdp_port, driver_hint?, created_at }` (`driver_hint` = `dev-browser --connect <port>` when the
  port is known) — sets `push-readiness.json`'s `handoff` to its path, leaves the
  browser window open and logs `handoff → computer use: read annonces/<slug>/handoff.json, then
  finish in the open browser window (leboncoin cu-sheet <slug>)`. `login-required`,
  `--diagnostic` and `--dry-run` (intentionally non-submitting) never write or remove it. A
  successful publish deletes a stale one.
- Exit 0 published / diagnostic / dry-run; 2 if `login-required` / `not-published` /
  `incomplete` / `form-error`; 1 on a fatal error.

## `delete <slug>`  *(advanced, CDP, write)*
Navigate to the published ad (by stored `leboncoin_id`/`leboncoin_url`), find « Supprimer »
(ad page → « … » menu → the ad's card on « mes annonces »), confirm, and set `status: deleted`
**only with proof** (a deletion message, or the ad page reloaded and gone); otherwise
`reason: "unconfirmed"`, status unchanged, `delete-unconfirmed.png` saved.
- The control, the dialog and the proof must belong to the ad (its `leboncoin_id` in the page URL or
  in its card's link). A dialog that names or links another ad is not confirmed; two equally
  plausible controls mean no click.
- Prompts `y/N` unless `--yes`. Pre-flights the login check (`login-required`).
- `--dry-run` — find the control and stop: no question, no click, no file (`reason: "dry-run"`,
  `place` = where it was found).
- Exit 0 deleted / dry-run; 2 if aborted / login-required / control-not-found / unconfirmed; 1 on a fatal error.

## `edit` / `renew` / `mark-sold` / `deactivate` / `reactivate` `<slug>`  *(advanced, CDP, write)*
Manage an existing ad. All pre-flight the login check; all confirm `y/N` unless `--yes`.
Controls are found on the ad page, in its « … » menu, then in its card on « mes annonces »;
`mark-sold` / `deactivate` / `reactivate` change the local status **only with proof** (a
confirmation sentence, or the opposite control appearing), else `unconfirmed` +
`manage-unconfirmed.png`. Clicks and proofs are tied to the ad as in `delete`, and `--dry-run`
works the same way.
- `edit` — re-open the ad's modify form and fill it with the same wizard as `publish` (photos are
  not re-uploaded), save `edit-preview.png`; semi-auto (review + click « Enregistrer » yourself,
  or `--yes` to submit). `--no-screenshot` to skip. Status unchanged. From `published`/`paused`.
- `renew` — bump / « remettre en avant » (no status change). From `published`.
- `mark-sold` — → `status: sold` + `sold_at`. From `published`/`paused`.
- `deactivate` — pause → `status: paused` + `paused_at`. From `published`.
- `reactivate` — back online → `status: published`. From `paused`.
- Exit 0 on success / dry-run; 2 if `aborted` / `login-required` / `action-failed` / `unconfirmed`; 1 (throws) on a wrong
  starting status or a never-published ad.

## `cu-sheet <slug> [--action <a>]`  *(pure, no CDP)*
Build the sheet an agent follows to do an account action by **computer use** (screenshots,
clicks, typing) in the user's own, already logged-in browser. Writes
`annonces/<slug>/computer-use.md`. `--action` is `publish` (default) | `edit` | `delete` |
`renew` | `mark-sold` | `deactivate` | `reactivate`.
- `publish` selects the wizard by category. Real estate uses seven steps ending on
  « Vos coordonnées ». The standard wizard has three steps with the labels and the annonce.md
  value for each control — step 1 title + suggested category; step 2 the absolute photo paths,
  a check of every attribute Leboncoin prefilled against `attributes`, condition « État »; step 3
  the description that **replaces** Leboncoin's AI-prefilled text, « Je vends » + price, the
  `address` (missing → stop and ask the user) and the stop before the publishing « Continuer »
  (see `computer-use.md`); the photos folder and the OS file-dialog recipe; per step, the visible labels and which are
  required (when `form-map.json` exists — run `inspect` or `publish --diagnostic` first); a
  resume block at the top when `handoff.json` exists; and the safety rules. `--json` prints
  `{ slug, action, deposit_url, start_url, handoff, values (incl. photos_dir), form_steps, safety }`.
  Refuses an invalid annonce (`validate`).
- Other actions: an ordered playbook — the start URL (the ad's `leboncoin_url`; « Mes annonces »
  `https://www.leboncoin.fr/compte/part/mes-annonces` when it is unknown, and always for
  `reactivate`), how to recognise the ad (title, price, `leboncoin_id`), the controls to click
  (the same labels the CDP engine looks for: ad page, then its « … » menu, then its card in
  « Mes annonces »), the confirmation dialog, the **proof of success** (the same proof the CDP
  engine requires), the **stop rule** (`delete` / `mark-sold`: the user confirms in the chat
  before the click; `edit`: stop before « Enregistrer » unless the user asked; `renew`: stop on
  any paid-option page) and the exact `record` command to run afterwards. `edit` also lists
  every value from `annonce.md` the form must end up with. `--json` prints
  `{ slug, action, summary, start_url, ad, steps, changes?, proof, stop_rule, record, notes, safety }`.
- Rule for an ad the annonce does not know: a missing `leboncoin_url` / `leboncoin_id`, or a
  local status that does not match the action, never refuses — it becomes a « Check first »
  note (find the ad in « Mes annonces » by title and price, copy its URL for `record`). Only a
  `deleted` annonce is refused. `edit` refuses invalid values (the `validate` gate without its
  `status: draft` rule); the other actions have no content gate.
- Exit 0; 1 on an unknown `--action`, a refused annonce, or (prints the validation report) an
  invalid one. Playbook: `references/computer-use.md`.

## `open [<slug>] --real [--action <a>]`  *(no CDP)*
Open the page in the user's **own** browser through the OS — no CDP, no scraper profile, no
remote-debugging port: macOS `open -a "<App>" <url>`, with the app name taken from the
remembered / detected browser binary (`--browser brave` once →
`/Applications/Brave Browser.app/…` → `Brave Browser`), else plain `open <url>` (the default
browser); Linux `xdg-open <url>`. Spawned with an argument array (no shell). Other platforms:
exit 1 (open the URL by hand).
- Target: `--url <u>` > the `--action`'s start page (see `cu-sheet`; `publish` = the deposit
  form) > the slug's `leboncoin_url` when `published`/`paused` (unless `--deposit`) > the
  deposit form.
- `--json` prints `{ url, mode: "real", browser }` (`browser` = the macOS app, or `default`).

## `open [<slug>]`  *(advanced, CDP, read-only)*
Without `--real`: launch (or reuse) the isolated scraper browser and navigate to the same
target. Drives nothing else; disconnects and **leaves the window open**. Prints the CDP port and
`http://127.0.0.1:<port>`, then `driver → dev-browser --connect <port>` when `dev-browser` is on
`PATH` (optional, not a dependency; never let it launch its own browser), else an install hint
(`npm i -g dev-browser`). The scraper profile must be logged in once (`login`).
- Takes the browser options (`--browser`, `--chrome-path`, `--port`, `--reset-profile`,
  `--copy-profile`). `--json` prints `{ url, port, endpoint, devBrowser: { available, command } }`.

## `record <slug> --url '<ad url>'`  *(pure, no CDP)*
Write back an action done by computer use: `leboncoin_url`, `leboncoin_id` (parsed from
`https://www.leboncoin.fr/ad/<category>/<id>` or `…/<id>.htm`, the same patterns `publish`
uses), `status` and its timestamp (`published_at` only when it becomes `published` and is not
set yet; `sold_at` / `paused_at` / `deleted_at` likewise; `paused_at` is cleared when a paused
ad goes back to `published`). Removes `handoff.json`.
- `--status <published|sold|paused|deleted|renewed>` (default `published`). `renewed` (after a
  bump) keeps `status: published` and stamps `renewed_at`.
- Exit 0; 1 if `--url` is missing or not a leboncoin.fr ad URL, on an unknown `--status`, or when
  the URL is another ad than the annonce's `leboncoin_id` (only a new publication of a draft,
  deleted or sold annonce takes a new id).

## `list` (alias `status`)
List local annonces with status, price and title.
- `--status <draft|published|deleted|sold|paused>` — filter.
- `--json` prints the array.

## `scrape`  *(CDP, read-only — the original scraper)*
Preserves the original flags: `--query`/`-q`, `--output`/`-o`, `--config`/`-c`,
`--with-details`/`-d`, `--details-only`, `--search-only`, `--max-pages`, `--rate-limit`,
`--retries`, `--output-dir`, `--save-raw`, `--browser`/`-b`, `--chrome-path`,
`--port`/`-p`, `--timeout`, `--reset-profile`, `--copy-profile`. No login needed. Writes JSON to `--output-dir` (default
`./assets`). A bare `--query macbook` is a **text search** (`text=macbook`). Results are read from
`__NEXT_DATA__`, else inline JSON, else the JSON the page downloads, else the `/ad/` links;
pagination uses the `/_next/data` route and falls back to real `&page=N` navigation.
`--save-raw` also writes the raw first-page payload (`raw_<name>.json`).
- `--retries <n>` (default 5) — how many times a result page after the first, or an ad, is read again
  when it did not load. A refusal (403, 404…) or an unsolved captcha is not insisted on.
- `--json` prints `{complete,results,details,failed[],failedPath?}`.
- Exit 2 when a result page or an ad could not be read: the files hold what was read, and
  `failed_<name>.json` lists the rest (`[{url,error}]`).

> Note: the old top-level invocation `pnpm start -- --query …` is now
> `node scripts/leboncoin.mjs scrape --query …` (a breaking change in 3.0).

## Offline demo
`pnpm run demo` = `validate example-annonce --annonces-dir assets` — runs the committed
bundle with no CDP and must exit 0.
