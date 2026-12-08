#!/usr/bin/env node
/**
 * CLI: `pnpm bench:drivers`
 * Installs chromedriver (matching stock Chrome) and geckodriver 0.37.1 into
 * ~/.cache/pretext-lab/drivers. Idempotent. Preflight never downloads.
 */
import { existsSync } from "node:fs";
import { mkdir, symlink, unlink, copyFile, chmod } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  Browser,
  canDownload,
  computeExecutablePath,
  detectBrowserPlatform,
  install,
  resolveBuildId,
} from "@puppeteer/browsers";
import { download as downloadGeckodriver } from "geckodriver";
import { BROWSER_APP_PATHS } from "./browser-paths";
import {
  cachedChromedriverPath,
  cachedGeckodriverPath,
  chooseChromedriverBuildId,
  driversCacheDir,
  GECKODRIVER_VERSION,
  parseDriverMajorFromOutput,
  parseMajorVersion,
} from "./driver-cache";

export {
  cachedChromedriverPath,
  cachedGeckodriverPath,
  chooseChromedriverBuildId,
  driversCacheDir,
  GECKODRIVER_VERSION,
  parseDriverMajorFromOutput,
  parseMajorVersion,
};

const execFileAsync = promisify(execFile);

export async function readStockChromeVersion(
  exec: typeof execFileAsync = execFileAsync,
  exists: (p: string) => boolean = existsSync,
): Promise<string> {
  const app = BROWSER_APP_PATHS.chrome;
  if (!exists(app)) {
    throw new Error(`stock Chrome not found at ${app}`);
  }
  const info = path.join(app, "Contents", "Info");
  const { stdout } = await exec("defaults", ["read", info, "CFBundleShortVersionString"], {
    encoding: "utf8",
  });
  const version = String(stdout).trim();
  if (!version) throw new Error("empty CFBundleShortVersionString for Google Chrome");
  return version;
}

type PuppeteerFns = {
  detectPlatform: typeof detectBrowserPlatform;
  canDownload: typeof canDownload;
  resolveBuildId: typeof resolveBuildId;
  install: typeof install;
  computeExecutablePath: typeof computeExecutablePath;
};

async function ensureLinkOrCopy(target: string, linkPath: string): Promise<void> {
  try {
    await unlink(linkPath);
  } catch {
    /* absent */
  }
  try {
    await symlink(target, linkPath);
  } catch {
    await copyFile(target, linkPath);
    await chmod(linkPath, 0o755);
  }
}

export async function installChromedriver(opts: {
  chromeVersion: string;
  cacheDir?: string;
  puppeteer?: Partial<PuppeteerFns>;
}): Promise<{ path: string; buildId: string; fallbackToMajor: boolean }> {
  const cacheDir = opts.cacheDir ?? driversCacheDir();
  const puppeteerCache = path.join(cacheDir, "puppeteer");
  await mkdir(puppeteerCache, { recursive: true });

  const api: PuppeteerFns = {
    detectPlatform: opts.puppeteer?.detectPlatform ?? detectBrowserPlatform,
    canDownload: opts.puppeteer?.canDownload ?? canDownload,
    resolveBuildId: opts.puppeteer?.resolveBuildId ?? resolveBuildId,
    install: opts.puppeteer?.install ?? install,
    computeExecutablePath: opts.puppeteer?.computeExecutablePath ?? computeExecutablePath,
  };

  const platform = api.detectPlatform();
  if (!platform) throw new Error("could not detect browser platform for chromedriver install");

  const exactAvailable = await api.canDownload({
    browser: Browser.CHROMEDRIVER,
    platform,
    buildId: opts.chromeVersion.trim(),
    cacheDir: puppeteerCache,
  });
  const choice = chooseChromedriverBuildId(opts.chromeVersion, exactAvailable);
  const buildId = choice.fallbackToMajor
    ? await api.resolveBuildId(Browser.CHROMEDRIVER, platform, choice.buildId)
    : choice.buildId;

  await api.install({
    browser: Browser.CHROMEDRIVER,
    platform,
    buildId,
    cacheDir: puppeteerCache,
  });

  const executable = api.computeExecutablePath({
    browser: Browser.CHROMEDRIVER,
    platform,
    buildId,
    cacheDir: puppeteerCache,
  });
  const stable = path.join(cacheDir, "chromedriver");
  await ensureLinkOrCopy(executable, stable);
  return { path: stable, buildId, fallbackToMajor: choice.fallbackToMajor };
}

export async function installGeckodriverBinary(opts: {
  version?: string;
  cacheDir?: string;
  download?: typeof downloadGeckodriver;
}): Promise<{ path: string; version: string }> {
  const version = opts.version ?? GECKODRIVER_VERSION;
  const cacheDir = opts.cacheDir ?? driversCacheDir();
  await mkdir(cacheDir, { recursive: true });
  const download = opts.download ?? downloadGeckodriver;
  const downloaded = await download(version, cacheDir);
  const stable = path.join(cacheDir, "geckodriver");
  await ensureLinkOrCopy(downloaded, stable);
  return { path: stable, version };
}

async function main(): Promise<void> {
  const cache = driversCacheDir();
  await mkdir(cache, { recursive: true });
  console.log(`drivers cache: ${cache}`);

  const chromeVersion = await readStockChromeVersion();
  console.log(`stock Chrome: ${chromeVersion}`);
  const chrome = await installChromedriver({ chromeVersion, cacheDir: cache });
  console.log(
    `chromedriver: ${chrome.path} (buildId=${chrome.buildId}${chrome.fallbackToMajor ? ", major fallback" : ""})`,
  );

  const gecko = await installGeckodriverBinary({ cacheDir: cache });
  console.log(`geckodriver: ${gecko.path} (v${gecko.version})`);
}

const isMain = process.argv[1]?.endsWith("drivers.ts") || process.argv[1]?.endsWith("drivers.js");
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
