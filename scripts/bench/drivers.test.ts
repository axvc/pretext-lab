import { describe, expect, it, vi } from "vitest";
import { Browser, BrowserPlatform } from "@puppeteer/browsers";
import { chooseChromedriverBuildId } from "./driver-cache";
import { installChromedriver } from "./drivers";

describe("installChromedriver (mocked @puppeteer/browsers)", () => {
  it("installs the exact buildId when canDownload is true", async () => {
    const install = vi.fn(async () => ({}) as never);
    const resolveBuildId = vi.fn(async () => "158.0.9999.0");
    const computeExecutablePath = vi.fn(() => "/cache/puppeteer/chromedriver/mac_arm-158.0.6533.72/chromedriver-mac-arm64/chromedriver");
    const canDownload = vi.fn(async () => true);

    // Avoid real fs link into /tmp by pointing cache at a writable temp via mock compute path
    // and catching ensureLinkOrCopy — instead spy through puppeteer only and assert choice.
    const choice = chooseChromedriverBuildId("158.0.6533.72", true);
    expect(choice).toEqual({ buildId: "158.0.6533.72", fallbackToMajor: false });

    // Exercise installChromedriver's decision path with mocks; use a no-op link by
    // making computeExecutablePath return a path we will not actually open if install throws
    // after install — wrap mkdir/link by using a real temp cache.
    const { mkdtemp, writeFile, chmod } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const cacheDir = await mkdtemp(path.join(tmpdir(), "pretext-drivers-"));
    const fakeBin = path.join(cacheDir, "real-chromedriver");
    await writeFile(fakeBin, "#!/bin/sh\n");
    await chmod(fakeBin, 0o755);

    const result = await installChromedriver({
      chromeVersion: "158.0.6533.72",
      cacheDir,
      puppeteer: {
        detectPlatform: () => BrowserPlatform.MAC_ARM,
        canDownload,
        resolveBuildId,
        install,
        computeExecutablePath: () => fakeBin,
      },
    });

    expect(canDownload).toHaveBeenCalledWith(
      expect.objectContaining({
        browser: Browser.CHROMEDRIVER,
        buildId: "158.0.6533.72",
      }),
    );
    expect(resolveBuildId).not.toHaveBeenCalled();
    expect(install).toHaveBeenCalledWith(
      expect.objectContaining({ buildId: "158.0.6533.72", browser: Browser.CHROMEDRIVER }),
    );
    expect(result.buildId).toBe("158.0.6533.72");
    expect(result.fallbackToMajor).toBe(false);
    expect(result.path).toBe(path.join(cacheDir, "chromedriver"));
  });

  it("falls back to resolveBuildId for the major when exact build is unavailable", async () => {
    const { mkdtemp, writeFile, chmod } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const cacheDir = await mkdtemp(path.join(tmpdir(), "pretext-drivers-"));
    const fakeBin = path.join(cacheDir, "real-chromedriver");
    await writeFile(fakeBin, "#!/bin/sh\n");
    await chmod(fakeBin, 0o755);

    const install = vi.fn(async () => ({}) as never);
    const resolveBuildId = vi.fn(async () => "158.0.9999.0");
    const canDownload = vi.fn(async () => false);

    const result = await installChromedriver({
      chromeVersion: "158.0.6533.72",
      cacheDir,
      puppeteer: {
        detectPlatform: () => BrowserPlatform.MAC_ARM,
        canDownload,
        resolveBuildId,
        install,
        computeExecutablePath: () => fakeBin,
      },
    });

    expect(resolveBuildId).toHaveBeenCalledWith(Browser.CHROMEDRIVER, BrowserPlatform.MAC_ARM, "158");
    expect(install).toHaveBeenCalledWith(expect.objectContaining({ buildId: "158.0.9999.0" }));
    expect(result.fallbackToMajor).toBe(true);
    expect(result.buildId).toBe("158.0.9999.0");
  });
});
