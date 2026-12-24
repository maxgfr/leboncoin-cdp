/**
 * The read-only scraper, exposed as the `scrape` subcommand. This is the
 * original index.ts main() loop, lifted verbatim into a function so the CLI can
 * dispatch to it (and so importing config.ts — with its browser-profile side
 * effects — only happens when a CDP command actually runs).
 */
import fs from "node:fs";
import { connectAndNavigate } from "./browser";
import { readPageSnapshot } from "./page-payload";
import { type FailedPage, scrapeAllSearchPages, scrapeAdDetails } from "./scraper";
import { formatDateWithTimestamp } from "./utils";
import { normalizeSearchInput } from "./query";
import type { Ad } from "./types";
import { logger } from "./logger";
import { config, selectBrowser } from "./config";
import type { BrowserType } from "./config";

export interface ScrapeOptions {
  query?: string;
  output?: string;
  configFile?: string;
  detailsOnly?: boolean;
  searchOnly?: boolean;
  withDetails?: boolean;
  resetProfile?: boolean;
  /** Seed a NEW scraper profile from the real browser profile (may log the real browser out). */
  copyProfile?: boolean;
  browser?: BrowserType;
  chromePath?: string;
  debuggingPort?: number;
  pageTimeout?: number;
  maxRetries?: number;
  rateLimit?: number;
  maxPages?: number;
  outputDir?: string;
  saveRaw?: boolean;
}

async function loadConfigFile(configPath: string): Promise<{ query: string; output?: string }> {
  try {
    const content = fs.readFileSync(configPath, "utf8");
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`Failed to load config file ${configPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export interface ScrapeResult {
  /** False when a result page or an ad could not be read: the files then hold only part of the search. */
  complete: boolean;
  results: number;
  details: number;
  failed: FailedPage[];
  /** The list of failures, when there are any. */
  failedPath?: string;
}

export async function runScrape(args: ScrapeOptions): Promise<ScrapeResult> {
  // Browser selection: --browser > --chrome-path > env > remembered choice > auto-detect.
  // --reset-profile wipes that browser's scraper profile so it gets re-created
  // (fresh, or copied from the real profile with --copy-profile).
  selectBrowser({ browser: args.browser, chromePath: args.chromePath, resetProfile: args.resetProfile, copyProfile: args.copyProfile });
  if (args.debuggingPort) config.browser.debuggingPort = args.debuggingPort;
  if (args.pageTimeout) config.browser.timeout = args.pageTimeout;
  if (args.maxRetries !== undefined) config.scraping.maxRetries = args.maxRetries;
  if (args.rateLimit !== undefined) config.scraping.rateLimit = args.rateLimit;
  if (args.maxPages) config.scraping.maxPages = args.maxPages;
  if (args.outputDir) config.output.directory = args.outputDir;
  if (args.saveRaw) config.output.saveRawJson = true;

  let rawQuery: string;
  let outputName: string;

  if (args.configFile) {
    const configData = await loadConfigFile(args.configFile);
    rawQuery = configData.query;
    outputName = configData.output || "search_" + formatDateWithTimestamp(new Date());
  } else {
    rawQuery = args.query || "category=9&locations=75012__48.84105_2.38928_5000&price=150000-300000";
    outputName = args.output || "search_" + formatDateWithTimestamp(new Date());
  }

  // Normalize input: accept full URL (/recherche or /carte map view),
  // path+query, or raw query params — and translate map params to /recherche.
  const search = normalizeSearchInput(rawQuery, config.api.baseUrl);
  logger.info(`Navigating to: ${search.navigateUrl}`);

  // Connect to browser and navigate to the search URL
  const cdp = await connectAndNavigate(search.navigateUrl);

  try {
    let buildId = "";
    let results = 0;
    let detailCount = 0;
    const failed: FailedPage[] = [];

    if (!args.detailsOnly) {
      const searchResult = await scrapeAllSearchPages(cdp, search);
      buildId = searchResult.buildId;
      results = searchResult.ads.length;
      failed.push(...searchResult.failed);
      fs.mkdirSync(config.output.directory, { recursive: true });
      const outputPath = `${config.output.directory}/${outputName}.json`;
      fs.writeFileSync(outputPath, JSON.stringify(searchResult.ads, null, 2));
      logger.success(`Saved ${searchResult.ads.length} results to ${outputPath} (source: ${searchResult.source})`);
      if (config.output.saveRawJson) {
        // The untouched first-page payload: what to diff when the site changes shape.
        const rawPath = `${config.output.directory}/raw_${outputName}.json`;
        fs.writeFileSync(rawPath, JSON.stringify(searchResult.rawFirstPage, null, 2));
        logger.info(`Saved the raw first-page payload to ${rawPath}`);
      }
    }

    if (args.withDetails || args.detailsOnly) {
      const resultsPath = `${config.output.directory}/${outputName}.json`;

      if (!fs.existsSync(resultsPath)) {
        throw new Error(`Results file not found: ${resultsPath}. Run without --details-only first.`);
      }

      const ads: Ad[] = JSON.parse(fs.readFileSync(resultsPath, "utf8"));
      results = ads.length;
      const urls = ads.map((ad) => ad.url).filter(Boolean);
      for (const ad of ads) if (!ad.url) failed.push({ url: "", error: `ad ${ad.list_id} has no URL: its details were not read` });
      const detailsPath = `${config.output.directory}/details_${outputName}.json`;

      if (urls.length > 0) {
        // --details-only: take the buildId from the current page when it has one.
        // Without it, details are read by visiting each ad page (slower, same data).
        if (!buildId) buildId = (await readPageSnapshot(cdp)).buildId ?? "";
        if (!buildId) logger.warn("No Next.js buildId on the page — reading each ad page directly.");

        const details = await scrapeAdDetails(cdp, urls, buildId);
        fs.writeFileSync(detailsPath, JSON.stringify(details.success, null, 2));
        logger.success(`Saved ${details.success.length} ad details to ${detailsPath}`);
        detailCount = details.success.length;
        failed.push(...details.failed);
      } else {
        // The details of an earlier search under the same name would pass for this one's.
        fs.writeFileSync(detailsPath, "[]");
        logger.warn("No URLs found in results file");
      }
    }

    const failedPath = `${config.output.directory}/failed_${outputName}.json`;
    if (failed.length > 0) {
      fs.writeFileSync(failedPath, JSON.stringify(failed, null, 2));
      logger.error(`Partial scrape: ${failed.length} page(s) could not be read — see ${failedPath}`);
      return { complete: false, results, details: detailCount, failed, failedPath };
    }
    // A list left by a previous partial run under the same name would contradict this one.
    fs.rmSync(failedPath, { force: true });
    logger.success("All tasks completed successfully");
    return { complete: true, results, details: detailCount, failed };
  } finally {
    cdp.disconnect();
  }
}
