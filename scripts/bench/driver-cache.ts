import os from "node:os";
import path from "node:path";

/** Pinned Mozilla geckodriver binary (worked with Firefox 161 in the spike). */
export const GECKODRIVER_VERSION = "0.37.1";

export function driversCacheDir(home = os.homedir()): string {
  return path.join(home, ".cache", "pretext-lab", "drivers");
}

export function cachedChromedriverPath(home = os.homedir()): string {
  return path.join(driversCacheDir(home), "chromedriver");
}

export function cachedGeckodriverPath(home = os.homedir()): string {
  return path.join(driversCacheDir(home), "geckodriver");
}

/** First dotted segment of a version string (`158.0.1` → `158`). */
export function parseMajorVersion(version: string): string | null {
  const match = version.trim().match(/^(\d+)/);
  return match?.[1] ?? null;
}

/** Extract a major from chromedriver / geckodriver `--version` stdout. */
export function parseDriverMajorFromOutput(out: string): string | null {
  const match = out.match(/(\d+)\./);
  return match?.[1] ?? null;
}

/**
 * Choose which chromedriver buildId to install for a stock Chrome version.
 * Prefer the exact build; otherwise fall back to the latest build for that major milestone.
 */
export function chooseChromedriverBuildId(
  chromeVersion: string,
  exactAvailable: boolean,
): { buildId: string; fallbackToMajor: boolean } {
  const major = parseMajorVersion(chromeVersion);
  if (!major) throw new Error(`unparseable Chrome version: ${chromeVersion}`);
  if (exactAvailable) return { buildId: chromeVersion.trim(), fallbackToMajor: false };
  return { buildId: major, fallbackToMajor: true };
}
