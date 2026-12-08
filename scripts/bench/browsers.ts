/**
 * Launch stock Chrome / Firefox / Safari through WebdriverIO, with the driver
 * spawned by us on a free port so WDIO does not auto-download browsers or drivers.
 */
import { createConnection, createServer, type AddressInfo } from "node:net";
import { spawn, type ChildProcess, execFile as execFileCb } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { remote } from "webdriverio";
import { BROWSER_APP_PATHS } from "./browser-paths";
import { sleep } from "./deadline";
import { realExec } from "./exec";
import { createProfileDir } from "./firefox-profile";
import {
  CHROME_PROFILE_PREFIX,
  findPidsWithPgrep,
  firefoxPgrepArgs,
  firefoxProfileTmpPrefix,
  quitLeftoverSafari,
  safariAutomationPgrepArgs,
  terminatePids,
} from "./teardown";
import type { BrowserName } from "./types";

export type { BrowserName };
export { withDeadline, sleep } from "./deadline";
export { BROWSER_APP_PATHS, BROWSER_PGREP_NAMES } from "./browser-paths";

const execFileAsync = promisify(execFileCb);

export type BrowserHandle = {
  name: BrowserName;
  browser: WebdriverIO.Browser;
  version: string;
  driver: { name: string; version: string };
  headless: boolean;
  close(): Promise<void>;
};

export type LaunchOpts = {
  headless: boolean;
  chromedriver?: string;
  geckodriver?: string;
  windowSize?: { width: number; height: number };
  connectionRetryTimeout: number;
};

const CHROME_APP = BROWSER_APP_PATHS.chrome;
const CHROME_BIN = `${CHROME_APP}/Contents/MacOS/Google Chrome`;

const trackedPids = new Set<number>();

export function trackPid(pid: number | undefined): void {
  if (pid !== undefined && pid > 0) trackedPids.add(pid);
}

export function untrackPid(pid: number | undefined): void {
  if (pid !== undefined) trackedPids.delete(pid);
}

export function trackedProcessIds(): number[] {
  return [...trackedPids];
}

export async function killTrackedProcesses(): Promise<void> {
  for (const pid of [...trackedPids]) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* gone */
    }
  }
  await sleep(500);
  for (const pid of [...trackedPids]) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* gone */
    }
    untrackPid(pid);
  }
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address() as AddressInfo;
      const port = addr.port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on("error", reject);
  });
}

export async function waitForTcp(host: string, port: number, deadlineMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host, port }, () => {
        socket.end();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
      socket.setTimeout(500, () => {
        socket.destroy();
        resolve(false);
      });
    });
    if (ok) return;
    await sleep(250);
  }
  throw new Error(`TCP ${host}:${port} did not accept within ${deadlineMs}ms`);
}

function spawnTracked(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv } = {}): ChildProcess {
  const child = spawn(cmd, args, {
    stdio: "ignore",
    env: opts.env ?? process.env,
    detached: false,
  });
  trackPid(child.pid);
  child.on("exit", () => untrackPid(child.pid));
  return child;
}

async function killProcessTree(child: ChildProcess | undefined): Promise<void> {
  if (!child?.pid) return;
  const pid = child.pid;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    untrackPid(pid);
    return;
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
      await sleep(200);
    } catch {
      untrackPid(pid);
      return;
    }
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* gone */
  }
  untrackPid(pid);
}

export async function readAppVersion(appPath: string, exec = execFileAsync): Promise<string> {
  const info = path.join(appPath, "Contents", "Info");
  const { stdout } = await exec("defaults", ["read", info, "CFBundleShortVersionString"], {
    encoding: "utf8",
  });
  return String(stdout).trim();
}

export async function launchBrowser(name: BrowserName, opts: LaunchOpts): Promise<BrowserHandle> {
  const windowSize = opts.windowSize ?? { width: 1280, height: 900 };
  if (name === "safari" && opts.headless) {
    throw new Error("Safari has no headless mode; refuse headless Safari");
  }
  if (name === "chrome") return launchChrome(opts, windowSize);
  if (name === "firefox") return launchFirefox(opts, windowSize);
  return launchSafari(opts, windowSize);
}

async function launchChrome(
  opts: LaunchOpts,
  windowSize: { width: number; height: number },
): Promise<BrowserHandle> {
  const chromedriver =
    opts.chromedriver ??
    path.join(os.homedir(), ".cache", "pretext-lab", "drivers", "chromedriver");
  if (!existsSync(chromedriver) && !opts.chromedriver) {
    // Fall back to PATH
  }
  const driverBin = opts.chromedriver ?? (existsSync(chromedriver) ? chromedriver : "chromedriver");
  const port = await freePort();
  // Prefix must match CHROME_PROFILE_PREFIX so leftover probes find runner Chrome.
  const profile = await mkdtemp(path.join(os.tmpdir(), CHROME_PROFILE_PREFIX));
  const driver = spawnTracked(driverBin, [`--port=${port}`]);
  await waitForTcp("127.0.0.1", port, 30_000);

  const driverVersion = await driverVersionOf(driverBin, ["--version"]);

  const browser = await remote({
    hostname: "127.0.0.1",
    port,
    path: "/",
    connectionRetryCount: 0,
    connectionRetryTimeout: opts.connectionRetryTimeout,
    // Long __bench.run calls must outlive the default BiDi response timeout (180s).
    bidiResponseTimeout: opts.connectionRetryTimeout,
    capabilities: {
      browserName: "chrome",
      "goog:chromeOptions": {
        binary: CHROME_BIN,
        args: [
          `--user-data-dir=${profile}`,
          "--no-first-run",
          "--no-default-browser-check",
          `--window-size=${windowSize.width},${windowSize.height}`,
          ...(opts.headless ? ["--headless=new"] : []),
        ],
      },
    },
  });

  const caps = browser.capabilities as { browserVersion?: string; browserName?: string; version?: string };
  const version = String(caps.browserVersion ?? caps.version ?? "");
  const browserName = String(caps.browserName ?? "chrome");
  if (/chrome-for-testing/i.test(browserName)) {
    await safeClose(browser, driver, async () => {
      await rm(profile, { recursive: true, force: true });
    });
    throw new Error(`refusing chrome-for-testing session (got browserName=${browserName})`);
  }

  await browser.setWindowSize(windowSize.width, windowSize.height);

  let closed = false;
  return {
    name: "chrome",
    browser,
    version,
    driver: { name: "chromedriver", version: driverVersion },
    headless: opts.headless,
    async close() {
      if (closed) return;
      closed = true;
      await safeClose(browser, driver, async () => {
        await rm(profile, { recursive: true, force: true });
      });
    },
  };
}

async function launchFirefox(
  opts: LaunchOpts,
  windowSize: { width: number; height: number },
): Promise<BrowserHandle> {
  const profileDir = await createProfileDir();
  const openArgs = [
    "-n",
    "-a",
    "Firefox",
    "--args",
    "-marionette",
    "-no-remote",
    "-profile",
    profileDir,
    ...(opts.headless ? ["-headless"] : []),
  ];
  // LaunchServices: Firefox cannot be a child of a remote shell.
  await execFileAsync("open", openArgs);
  await waitForTcp("127.0.0.1", 2828, 30_000);

  const geckodriverBin = opts.geckodriver ?? "geckodriver";
  const port = await freePort();
  const driver = spawnTracked(geckodriverBin, [
    "--port",
    String(port),
    "--connect-existing",
    "--marionette-port",
    "2828",
  ]);
  await waitForTcp("127.0.0.1", port, 30_000);
  const driverVersion = await driverVersionOf(geckodriverBin, ["--version"]);

  const browser = await remote({
    hostname: "127.0.0.1",
    port,
    path: "/",
    connectionRetryCount: 0,
    connectionRetryTimeout: opts.connectionRetryTimeout,
    bidiResponseTimeout: opts.connectionRetryTimeout,
    capabilities: {
      browserName: "firefox",
    },
  });

  const caps = browser.capabilities as { browserVersion?: string; version?: string };
  const version = String(caps.browserVersion ?? caps.version ?? "");
  await browser.setWindowSize(windowSize.width, windowSize.height);

  let closed = false;
  return {
    name: "firefox",
    browser,
    version,
    driver: { name: "geckodriver", version: driverVersion },
    headless: opts.headless,
    async close() {
      if (closed) return;
      closed = true;
      try {
        await browser.deleteSession();
      } catch {
        /* ignore */
      }
      await killProcessTree(driver);
      await terminateFirefoxWithProfile(profileDir);
    },
  };
}

/** Exported for unit tests — builds the pgrep argv used to find our Firefox. */
export { firefoxPgrepArgs };

export async function terminateFirefoxWithProfile(
  profileDir: string,
  deps: {
    exec?: typeof realExec;
    warn?: (message: string) => void;
    removeDir?: (dir: string) => Promise<void>;
    dirExists?: (dir: string) => boolean;
  } = {},
): Promise<void> {
  const exec = deps.exec ?? realExec;
  const warn = deps.warn ?? ((message: string) => console.warn(`warn: ${message}`));
  const removeDir =
    deps.removeDir ?? ((dir: string) => rm(dir, { recursive: true, force: true }));
  const dirExists = deps.dirExists ?? existsSync;

  const found = await findPidsWithPgrep(exec, firefoxPgrepArgs(profileDir));
  if (found.warning) warn(found.warning);
  await terminatePids(found.pids);

  const prefix = firefoxProfileTmpPrefix();
  if (!profileDir.startsWith(prefix)) {
    warn(`refusing to delete profile outside ${prefix}: ${profileDir}`);
    return;
  }
  try {
    await removeDir(profileDir);
  } catch (error) {
    warn(
      `failed to remove Firefox profile ${profileDir}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (dirExists(profileDir)) {
    warn(`Firefox profile dir still present after teardown: ${profileDir}`);
  }
}

async function launchSafari(
  opts: LaunchOpts,
  windowSize: { width: number; height: number },
): Promise<BrowserHandle> {
  const port = await freePort();
  const driver = spawnTracked("/usr/bin/safaridriver", ["-p", String(port)]);
  await waitForTcp("127.0.0.1", port, 30_000);
  const driverVersion = await driverVersionOf("/usr/bin/safaridriver", ["--version"]);

  const browser = await remote({
    hostname: "127.0.0.1",
    port,
    path: "/",
    connectionRetryCount: 0,
    connectionRetryTimeout: opts.connectionRetryTimeout,
    bidiResponseTimeout: opts.connectionRetryTimeout,
    capabilities: {
      browserName: "safari",
      // Safari vendor caps are valid at runtime; WDIO's standalone capability typings omit them.
      ...({
        "safari:automaticInspection": false,
        "safari:automaticProfiling": false,
      } as Record<string, boolean>),
    },
  });

  const caps = browser.capabilities as { browserVersion?: string; version?: string };
  const version = String(caps.browserVersion ?? caps.version ?? "");
  await browser.setWindowSize(windowSize.width, windowSize.height);

  let closed = false;
  return {
    name: "safari",
    browser,
    version,
    driver: { name: "safaridriver", version: driverVersion },
    headless: false,
    async close() {
      if (closed) return;
      closed = true;
      await safeClose(browser, driver, async () => {
        await quitLeftoverSafari({
          exec: realExec,
          findAutomationPids: () => findPidsWithPgrep(realExec, safariAutomationPgrepArgs()),
          terminate: (pids) => terminatePids(pids),
          warn: (message) => console.warn(`warn: ${message}`),
        });
      });
    },
  };
}

export async function safeClose(
  browser: WebdriverIO.Browser,
  driver: ChildProcess | undefined,
  after?: () => Promise<void>,
): Promise<void> {
  try {
    await browser.deleteSession();
  } catch {
    /* ignore */
  }
  await killProcessTree(driver);
  if (after) {
    try {
      await after();
    } catch {
      /* ignore */
    }
  }
}

async function driverVersionOf(bin: string, args: string[]): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, { encoding: "utf8" });
    return String(stdout || stderr).trim().split("\n")[0] ?? "unknown";
  } catch (error) {
    return error instanceof Error ? error.message : "unknown";
  }
}

/** DevTools dock heuristic: measure outer−inner before and after a run. */
export type DevtoolsProbe = { dockedW: number; dockedH: number };

export function evaluateDevtools(
  before: DevtoolsProbe,
  after: DevtoolsProbe,
  browserPreexisted: boolean,
): "closed" | "open" | "unknown" {
  if (browserPreexisted) return "unknown";
  const grewW = after.dockedW - before.dockedW > 160;
  const grewH = after.dockedH - before.dockedH > 160;
  if (grewW || grewH) return "open";
  const stable =
    Math.abs(after.dockedW - before.dockedW) <= 160 &&
    Math.abs(after.dockedH - before.dockedH) <= 160;
  return stable ? "closed" : "unknown";
}

export const DEVTOOLS_PROBE_FN = () => ({
  dockedW: window.outerWidth - window.innerWidth,
  dockedH: window.outerHeight - window.innerHeight,
});
