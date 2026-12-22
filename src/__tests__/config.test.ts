import { expect, test, describe, beforeAll, afterAll, vi } from "vitest";
import {
  browserKey,
  getBrowserAppName,
  detectUserDataDir,
  createWrapperDataDir,
  ensurePrivateDir,
  ensureScraperHome,
  getBrowserPath,
  keychainArgs,
  loadBrowserChoice,
  config,
  resetScraperProfile,
  saveBrowserChoice,
  selectBrowser,
} from "../config";
import type { BrowserType } from "../config";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

// Redirect the scraper home to a throwaway dir so the test suite never wipes
// the user's real ~/.lbc-scraper profile (cookies/login).
let testHome: string;
const prevHome = process.env.LBC_SCRAPER_HOME;
beforeAll(() => {
  testHome = fs.mkdtempSync(path.join(os.tmpdir(), "lbc-home-"));
  process.env.LBC_SCRAPER_HOME = testHome;
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.LBC_SCRAPER_HOME;
  else process.env.LBC_SCRAPER_HOME = prevHome;
  fs.rmSync(testHome, { recursive: true, force: true });
});

describe("getBrowserAppName", () => {
  test("detects Brave", () => {
    expect(getBrowserAppName("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser")).toBe("Brave Browser");
  });

  test("detects Chrome", () => {
    expect(getBrowserAppName("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")).toBe("Google Chrome");
  });

  test("detects Opera", () => {
    expect(getBrowserAppName("/Applications/Opera.app/Contents/MacOS/Opera")).toBe("Opera");
  });

  test("detects Chromium", () => {
    expect(getBrowserAppName("/Applications/Chromium.app/Contents/MacOS/Chromium")).toBe("Chromium");
  });

  test("defaults to Google Chrome for unknown path", () => {
    expect(getBrowserAppName("/usr/bin/some-browser")).toBe("Google Chrome");
  });
});

describe("detectUserDataDir", () => {
  const home = os.homedir();
  const platform = os.platform();

  test("Brave data dir", () => {
    const result = detectUserDataDir("/path/Brave Browser/binary");
    if (platform === "darwin") {
      expect(result).toBe(path.join(home, "Library", "Application Support", "BraveSoftware", "Brave-Browser"));
    } else if (platform === "linux") {
      expect(result).toBe(path.join(home, ".config", "BraveSoftware", "Brave-Browser"));
    }
  });

  test("Opera data dir", () => {
    const result = detectUserDataDir("/path/Opera/binary");
    if (platform === "darwin") {
      expect(result).toBe(path.join(home, "Library", "Application Support", "com.operasoftware.Opera"));
    } else if (platform === "linux") {
      expect(result).toBe(path.join(home, ".config", "opera"));
    }
  });

  test("Chromium data dir", () => {
    const result = detectUserDataDir("/path/Chromium/binary");
    if (platform === "darwin") {
      expect(result).toBe(path.join(home, "Library", "Application Support", "Chromium"));
    } else if (platform === "linux") {
      expect(result).toBe(path.join(home, ".config", "chromium"));
    }
  });

  test("Chrome data dir (default)", () => {
    const result = detectUserDataDir("/path/google-chrome");
    if (platform === "darwin") {
      expect(result).toBe(path.join(home, "Library", "Application Support", "Google", "Chrome"));
    } else if (platform === "linux") {
      expect(result).toBe(path.join(home, ".config", "google-chrome"));
    }
  });
});

describe("createWrapperDataDir", () => {
  test("creates a FRESH, isolated profile by default (never copies the real one: shared session tokens log the real browser out)", () => {
    resetScraperProfile();
    const real = fs.mkdtempSync(path.join(os.tmpdir(), "lbc-real-"));
    fs.writeFileSync(path.join(real, "Local State"), '{"real":true}');
    fs.mkdirSync(path.join(real, "Default"));
    fs.writeFileSync(path.join(real, "Default", "Cookies"), "session");

    const wrapper = createWrapperDataDir(real);
    expect(fs.existsSync(path.join(wrapper, "Local State"))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(wrapper, "Local State"), "utf8")).real).toBeUndefined();
    expect(fs.existsSync(path.join(wrapper, "Default", "Cookies"))).toBe(false);

    // An existing profile is reused as-is (fast path), even with the copy opt-in.
    fs.writeFileSync(path.join(wrapper, "marker"), "kept");
    expect(createWrapperDataDir(real, "chrome", true)).toBe(wrapper);
    expect(fs.existsSync(path.join(wrapper, "marker"))).toBe(true);
    expect(fs.existsSync(path.join(wrapper, "Default", "Cookies"))).toBe(false);

    fs.rmSync(real, { recursive: true });
    fs.rmSync(wrapper, { recursive: true });
  });

  test("selectBrowser({ copyProfile }) is the only way to turn the copy on", () => {
    expect(config.browser.copyProfile).toBe(false);
    selectBrowser({ chromePath: config.browser.chromePath, copyProfile: true, remember: false });
    expect(config.browser.copyProfile).toBe(true);
    config.browser.copyProfile = false;
  });

  test("copies the real profile only with the explicit opt-in (--copy-profile)", () => {
    // Ensure no pre-existing scraper profile interferes
    resetScraperProfile();

    // Create a temp dir with some test files (simulating real profile)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lbc-test-"));
    fs.writeFileSync(path.join(tmpDir, "Local State"), "{}");
    fs.writeFileSync(path.join(tmpDir, "testfile"), "content");
    fs.mkdirSync(path.join(tmpDir, "Default"));

    const wrapper = createWrapperDataDir(tmpDir, "chrome", true);
    expect(fs.existsSync(wrapper)).toBe(true);

    // Local State should exist and be a regular file (copied, not symlink)
    const localStatePath = path.join(wrapper, "Local State");
    expect(fs.existsSync(localStatePath)).toBe(true);
    expect(fs.lstatSync(localStatePath).isSymbolicLink()).toBe(false);

    // The wrapper should contain COPIES of all files (not symlinks)
    const testfilePath = path.join(wrapper, "testfile");
    expect(fs.existsSync(testfilePath)).toBe(true);
    expect(fs.lstatSync(testfilePath).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(testfilePath, "utf-8")).toBe("content");

    const defaultPath = path.join(wrapper, "Default");
    expect(fs.existsSync(defaultPath)).toBe(true);
    expect(fs.lstatSync(defaultPath).isSymbolicLink()).toBe(false);

    // Cleanup
    fs.rmSync(tmpDir, { recursive: true });
    fs.rmSync(wrapper, { recursive: true });
  });

  test("handles non-existent dir gracefully", () => {
    const wrapper = createWrapperDataDir("/nonexistent/path/1234", "chrome", true);
    expect(fs.existsSync(wrapper)).toBe(true);

    // Should still create a valid wrapper with Local State
    const localStatePath = path.join(wrapper, "Local State");
    expect(fs.existsSync(localStatePath)).toBe(true);

    fs.rmSync(wrapper, { recursive: true });
  });
});

describe("getBrowserPath", () => {
  test("throws for unknown browser type", () => {
    expect(() => getBrowserPath("firefox" as BrowserType)).toThrow("Unknown browser");
  });

  for (const platform of ["darwin", "linux"] as const) {
    test(`explains how to locate a missing browser on ${platform}`, () => {
      const system = vi.spyOn(os, "platform").mockReturnValue(platform);
      const access = vi.spyOn(fs, "accessSync").mockImplementation(() => {
        throw new Error("ENOENT");
      });
      try {
        expect(() => getBrowserPath("chromium")).toThrow(/chromium not found.*--chrome-path/i);
      } finally {
        access.mockRestore();
        system.mockRestore();
      }
    });
  }
});

describe("per-browser profiles (Brave support)", () => {
  test("Chrome keeps `profile`; Brave gets its own `profile-brave` (keychain-encrypted cookies are per browser)", () => {
    expect(browserKey("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser")).toBe("brave");
    expect(browserKey("/usr/bin/google-chrome")).toBe("chrome");
    const real = fs.mkdtempSync(path.join(os.tmpdir(), "lbc-real-"));
    fs.writeFileSync(path.join(real, "Local State"), "{}");
    const brave = createWrapperDataDir(real, "brave", true);
    expect(path.basename(brave)).toBe("profile-brave");
    fs.rmSync(brave, { recursive: true });
    fs.rmSync(real, { recursive: true });
  });

  test("the opt-in profile copy skips caches and lock files but keeps cookies", () => {
    const real = fs.mkdtempSync(path.join(os.tmpdir(), "lbc-real-"));
    fs.mkdirSync(path.join(real, "Default", "Cache"), { recursive: true });
    fs.mkdirSync(path.join(real, "Default", "Code Cache"), { recursive: true });
    fs.writeFileSync(path.join(real, "Default", "Cache", "blob"), "x");
    fs.writeFileSync(path.join(real, "Default", "Cookies"), "c");
    fs.writeFileSync(path.join(real, "SingletonLock"), "");
    fs.writeFileSync(path.join(real, "Local State"), "{}");
    const wrapper = createWrapperDataDir(real, "chromium", true);
    expect(fs.existsSync(path.join(wrapper, "Default", "Cookies"))).toBe(true);
    expect(fs.existsSync(path.join(wrapper, "Default", "Cache"))).toBe(false);
    expect(fs.existsSync(path.join(wrapper, "Default", "Code Cache"))).toBe(false);
    expect(fs.existsSync(path.join(wrapper, "SingletonLock"))).toBe(false);
    fs.rmSync(wrapper, { recursive: true });
    fs.rmSync(real, { recursive: true });
  });

  test("the browser choice is remembered for the next runs", () => {
    expect(loadBrowserChoice()).toBeNull();
    saveBrowserChoice("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser");
    expect(loadBrowserChoice()).toContain("Brave");
  });
});

describe("keychain (a profile created under a relocated HOME has none)", () => {
  const MOCK = ["--use-mock-keychain", "--password-store=basic"];
  const accountHome = os.userInfo().homedir;
  const withHome = (home: string, run: () => void) => {
    const spy = vi.spyOn(os, "homedir").mockReturnValue(home);
    try {
      run();
    } finally {
      spy.mockRestore();
      resetScraperProfile("chrome");
    }
  };

  test("a new profile in the user's own HOME uses the real keychain", () => {
    withHome(accountHome, () => expect(keychainArgs(createWrapperDataDir("/nonexistent"))).toEqual([]));
  });

  test("a new profile under another HOME gets the mock keychain, and keeps it", () => {
    withHome("/tmp/elsewhere", () => {
      expect(keychainArgs(createWrapperDataDir("/nonexistent"))).toEqual(MOCK);
      vi.mocked(os.homedir).mockReturnValue(accountHome);
      expect(keychainArgs(createWrapperDataDir("/nonexistent"))).toEqual(MOCK);
    });
  });

  test("a profile that may hold logins never switches keychain", () => {
    withHome(accountHome, () => {
      createWrapperDataDir("/nonexistent");
      vi.mocked(os.homedir).mockReturnValue("/tmp/elsewhere");
      expect(keychainArgs(createWrapperDataDir("/nonexistent"))).toEqual([]);
    });
    const real = fs.mkdtempSync(path.join(os.tmpdir(), "lbc-real-"));
    fs.writeFileSync(path.join(real, "Local State"), "{}");
    withHome("/tmp/elsewhere", () => expect(keychainArgs(createWrapperDataDir(real, "chrome", true))).toEqual([]));
    fs.rmSync(real, { recursive: true });
  });
});

describe.skipIf(process.platform === "win32")("scraper home permissions (owner-only: it holds cookies)", () => {
  const mode = (p: string) => fs.statSync(p).mode & 0o777;

  test("ensureScraperHome creates the home 0700 and tightens an existing one", () => {
    expect(mode(ensureScraperHome())).toBe(0o700);
    fs.chmodSync(testHome, 0o755);
    ensureScraperHome();
    expect(mode(testHome)).toBe(0o700);
  });

  test("ensurePrivateDir creates missing parents and the leaf owner-only", () => {
    const leaf = path.join(testHome, "a", "b");
    ensurePrivateDir(leaf);
    expect(mode(leaf)).toBe(0o700);
    expect(mode(path.join(testHome, "a"))).toBe(0o700);
    fs.rmSync(path.join(testHome, "a"), { recursive: true });
  });

  test("the scraper profile is 0700, fresh, copied or reused", () => {
    resetScraperProfile();
    const fresh = createWrapperDataDir("/nonexistent/path/1234");
    expect(mode(fresh)).toBe(0o700);
    fs.chmodSync(fresh, 0o755);
    expect(mode(createWrapperDataDir("/nonexistent/path/1234"))).toBe(0o700);
    fs.rmSync(fresh, { recursive: true });

    const real = fs.mkdtempSync(path.join(os.tmpdir(), "lbc-real-"));
    fs.chmodSync(real, 0o755);
    fs.writeFileSync(path.join(real, "Local State"), "{}");
    const copied = createWrapperDataDir(real, "chromium", true);
    expect(mode(copied)).toBe(0o700);
    fs.rmSync(copied, { recursive: true });
    fs.rmSync(real, { recursive: true });
  });
});
