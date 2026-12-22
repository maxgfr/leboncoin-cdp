/**
 * `comparables` — reuse the read-only scraper to pull live listings similar to a
 * draft, so the agent can ground price / category / attributes in what the site
 * actually shows. Writes comparables.json (raw Ad[]) and comparables.md (a
 * human-readable digest) into the annonce folder.
 */
import fs from "node:fs";
import path from "node:path";
import { connectAndNavigate } from "./browser";
import { buildQueryFromAnnonce, digest } from "./comparables-format";
import { config, selectBrowser } from "./config";
import type { BrowserType } from "./config";
import { logger } from "./logger";
import { parseAnnonce } from "./markdown";
import { normalizeSearchInput } from "./query";
import { type FailedPage, scrapeAdDetails, scrapeAllSearchPages } from "./scraper";
import type { Ad } from "./types";

export interface ComparablesOptions {
  query?: string;
  maxPages?: number;
  withDetails?: boolean;
  browser?: BrowserType;
  chromePath?: string;
  /** Seed a NEW scraper profile from the real browser profile (may log the real browser out). */
  copyProfile?: boolean;
  resetProfile?: boolean;
  debuggingPort?: number;
  pageTimeout?: number;
}

export async function runComparables(
  annoncesDir: string,
  slug: string,
  opts: ComparablesOptions = {},
): Promise<{ count: number; jsonPath: string; mdPath: string; complete: boolean; failed: FailedPage[] }> {
  const dir = path.join(annoncesDir, slug);
  const a = parseAnnonce(dir);
  const rawQuery = opts.query ?? buildQueryFromAnnonce(a);
  if (!rawQuery) {
    throw new Error(`cannot build a comparables query for "${slug}" — add a title/zipcode or pass --query`);
  }

  selectBrowser({ browser: opts.browser, chromePath: opts.chromePath, copyProfile: opts.copyProfile, resetProfile: opts.resetProfile });
  if (opts.debuggingPort) config.browser.debuggingPort = opts.debuggingPort;
  if (opts.pageTimeout) config.browser.timeout = opts.pageTimeout;
  config.scraping.maxPages = opts.maxPages && opts.maxPages > 0 ? opts.maxPages : 1;

  const search = normalizeSearchInput(rawQuery, config.api.baseUrl);
  logger.info(`Scraping comparables: ${search.navigateUrl}`);
  const cdp = await connectAndNavigate(search.navigateUrl);
  try {
    const { ads, buildId, failed } = await scrapeAllSearchPages(cdp, search);
    let enriched: Ad[] = ads;
    if (opts.withDetails && ads.length) {
      const detail = await scrapeAdDetails(
        cdp,
        ads.map((x) => x.url),
        buildId,
      );
      // An ad whose details could not be read keeps what the search said about it.
      const detailed = new Map(detail.success.map((x) => [String(x.list_id), x]));
      enriched = ads.map((x) => detailed.get(String(x.list_id)) ?? x);
      failed.push(...detail.failed);
    }
    const jsonPath = path.join(dir, "comparables.json");
    const mdPath = path.join(dir, "comparables.md");
    fs.writeFileSync(jsonPath, JSON.stringify(enriched, null, 2));
    fs.writeFileSync(mdPath, digest(a, enriched));
    logger.success(`Wrote ${enriched.length} comparable(s) to ${mdPath}`);
    if (failed.length) logger.error(`Partial comparables: ${failed.length} page(s) could not be read (${failed[0]?.url}: ${failed[0]?.error})`);
    return { count: enriched.length, jsonPath, mdPath, complete: failed.length === 0, failed };
  } finally {
    cdp.disconnect();
  }
}
