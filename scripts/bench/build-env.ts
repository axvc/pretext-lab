/** Env flags that switch Astro into a local bench build (dist-bench + drafts). */
export const BENCH_FLAGS = ["BENCH_BUILD", "BENCH_INCLUDE_DRAFTS"] as const;

/** Copy of `base` with both bench flags forced on. Does not mutate `base`. */
export function benchBuildEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...base, BENCH_BUILD: "1", BENCH_INCLUDE_DRAFTS: "1" };
}
