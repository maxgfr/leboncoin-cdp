# Markdown schema — the annonce contract

One folder per listing. Markdown is the source of truth; the CLI never invents content.

## Folder layout

```
annonces/<slug>/
  annonce.md        # frontmatter (structured fields) + body (= description)
  photos/           # *.jpg | *.jpeg | *.png | *.webp — the upload source of truth
  comparables.json  # written by `comparables` (raw Ad[])
  comparables.md    # written by `comparables` (human-readable digest for you)
  comparables-browser.json  # optional: what the --own-browser snippet returned (input of --import)
```

`<slug>` is the folder name and the local identity (letters, digits, `-`, `_`, `.`).

## Frontmatter fields

Parsed by a tiny YAML subset (flat scalars + one nested `attributes:` map + a
`photos:` list) — keep it simple; do not use anchors, multi-line scalars, or nested
lists beyond what is shown. A line it cannot read, a key set twice or an unknown `status` is an
error: nothing is skipped or guessed.

| Field | Type | Required to publish | Notes |
|---|---|---|---|
| `title` | string | yes (≥5 chars) | The ad title. |
| `category` | string | yes | The site's own category name, as shown in the deposit form (e.g. `"Ordinateurs"`); real estate requires an exact match. Other categories can fall back to a suggestion reported in the fill report. |
| `price` | number | yes (> 0) | Euros, read whole: `650`, `259 000 €` or `1.250,50`; anything else is an error. For Locations and Colocations this is a single rent amount. Ask about ambiguous charges. |
| `zipcode` | string | yes (`\d{5}`) | French postal code; drives the location autocomplete. |
| `city` | string | no | Resolved from the zipcode if blank. |
| `address` | string | no (warning when missing) | Full street address, e.g. `"12 rue de Charenton, 75012 Paris"`: the deposit form's « À quelle adresse se trouve le bien ? » needs the number, the street and the city. **Private**: Leboncoin does not show it on the ad. Ask the user for it; never invent it, never geolocate. |
| `condition` | string | no | Per category, e.g. `"Très bon état"`. |
| `shipping` | bool | no | Offer delivery. |
| `attributes` | map | no | Category-specific fields, e.g. `brand: "Apple"`. Same vocabulary as the scraper's `Ad.attributes`. Unknown keys are skipped (logged) at publish, never fatal. |
| `photos` | list | no | Explicit order: file names under `photos/`, one `- name` per line or `[a.jpg, b.jpg]`. Never a path, nor a link leading outside the listing folder. Empty list = every image in `photos/`, sorted. |
| `status` | enum | — | `draft` \| `published` \| `deleted` \| `sold` \| `paused`. Must be `draft` to publish. |
| `leboncoin_id` | string | (set by publish) | Numeric ad id captured from the published URL. |
| `leboncoin_url` | string | (set by publish) | The live ad URL. |
| `published_at` | ISO string | (set by publish) | |
| `deleted_at` | ISO string | (set by delete) | |
| `sold_at` | ISO string | (set by mark-sold) | |
| `paused_at` | ISO string | (set by deactivate; cleared on reactivate) | |
| `renewed_at` | ISO string | (set by `record --status renewed`) | Last bump (« Remettre en avant ») done by computer use; `status` stays `published`. |

The markdown **body** (everything after the closing `---`) is the description. Remove
`[À COMPLÉTER]`, `[TODO]` and `[TBD]` before publishing or editing.

For real estate, use field labels such as `Type de bien`, `Classe énergie` and `GES` under
`attributes`. For sales, include `Taxe foncière` and `Charges annuelles de copropriété`
when known. A pending DPE leaves both grades blank. Only an explicit exemption permits
`Non soumis au DPE`: it is the owner's legal statement, so `publish` and `edit` stop when the form
holds it and `annonce.md` does not.

## Status state machine

```
draft  --publish-->  published  --delete-->     deleted
                     published  --mark-sold-->  sold        (also from paused)
                     published  --deactivate--> paused
                     paused     --reactivate--> published
                     published  --edit-->       published   (re-fill, no status change)
```

- `validate` requires `status: draft`.
- `publish` refuses anything that is not a `draft`; on success it writes the
  `leboncoin_*` fields and flips `status` to `published`.
- `delete` requires `status: published` and a `leboncoin_id`; it sets `status: deleted` and `deleted_at`.
- `edit` re-opens the modify form for a `published`/`paused` ad and re-fills it (status unchanged).
- `renew` bumps a `published` ad (no status change). `mark-sold` → `sold` (+`sold_at`),
  `deactivate` → `paused` (+`paused_at`), `reactivate` → `published`. All require a `leboncoin_id`.
- Done by computer use instead, the same transitions are written by `record <slug> --url '<ad url>'
  --status published|sold|paused|deleted|renewed` (`renewed` keeps `published` and stamps
  `renewed_at`; `published` after `paused` clears `paused_at`).

## Example (valid draft)

```markdown
---
title: "MacBook Air M1 2020 — 256 Go, très bon état"
category: "Ordinateurs"
price: 650
zipcode: "75012"
city: "Paris"
address: "12 rue de Charenton, 75012 Paris"
condition: "Très bon état"
shipping: true
attributes:
  brand: "Apple"
  model: "MacBook Air M1"
  storage: "256 Go"
photos:
  - macbook.jpg
status: draft
---

MacBook Air M1 (2020), 8 Go RAM, 256 Go. Très bon état, batterie 92 %, chargeur
d'origine. Remise en main propre à Paris 12e ou envoi.
```

A committed working copy lives at `assets/example-annonce/` (used by the `demo` and the
Node-18 CI floor job).
