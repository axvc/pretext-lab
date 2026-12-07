export function detectBrowserName(userAgent: string = navigator.userAgent): string {
  switch (true) {
    case /Firefox/.test(userAgent):
      return "Firefox";
    case /Edg\//.test(userAgent):
      return "Edge";
    case /Chrome\//.test(userAgent):
      return "Chrome";
    case /Safari\//.test(userAgent):
      return "Safari";
    default:
      return "Unknown";
  }
}

/** Smallest observable step of performance.now(), in ms. Busy-waits until the clock ticks. */
export function measureTimerPrecisionMs(): number {
  const t0 = performance.now();
  let t1 = t0;
  while (t1 === t0) t1 = performance.now();
  return t1 - t0;
}

export type PageEnv = {
  userAgent: string;
  browserName: string;
  timerPrecisionMs: number;
  crossOriginIsolated: boolean;
  devicePixelRatio: number;
  hardwareConcurrency: number;
};

/** Browser-side facts only. Host facts (OS, hardware, load, driver) come from the driver script. */
export function collectPageEnv(): PageEnv {
  return {
    userAgent: navigator.userAgent,
    browserName: detectBrowserName(),
    timerPrecisionMs: measureTimerPrecisionMs(),
    crossOriginIsolated: window.crossOriginIsolated === true,
    devicePixelRatio: window.devicePixelRatio,
    hardwareConcurrency: navigator.hardwareConcurrency,
  };
}
