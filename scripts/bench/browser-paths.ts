import type { BrowserName } from "./types";

export const BROWSER_APP_PATHS: Record<BrowserName, string> = {
  chrome: "/Applications/Google Chrome.app",
  firefox: "/Applications/Firefox.app",
  safari: "/Applications/Safari.app",
};

export const BROWSER_PGREP_NAMES: Record<BrowserName, string> = {
  chrome: "Google Chrome",
  firefox: "firefox",
  safari: "Safari",
};
