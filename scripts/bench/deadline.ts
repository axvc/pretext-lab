/** Node-side watchdog: never shell out to `timeout` (missing on the Mac mini zsh). */
export async function withDeadline<T>(
  p: Promise<T>,
  ms: number,
  onTimeout: () => Promise<void>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void onTimeout()
        .catch(() => undefined)
        .finally(() => reject(new Error(`deadline exceeded after ${ms}ms`)));
    }, ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
