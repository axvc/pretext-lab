import { describe, expect, it } from "vitest";
import { BENCH_FLAGS, benchBuildEnv } from "./build-env";

describe("benchBuildEnv", () => {
  it("sets both bench flags and preserves the base env", () => {
    const base = { PATH: "/usr/bin", NODE_ENV: "test", BENCH_BUILD: "0" };
    const env = benchBuildEnv(base);
    expect(env.BENCH_BUILD).toBe("1");
    expect(env.BENCH_INCLUDE_DRAFTS).toBe("1");
    expect(env.PATH).toBe("/usr/bin");
    expect(env.NODE_ENV).toBe("test");
    expect(base.BENCH_BUILD).toBe("0");
    expect(BENCH_FLAGS).toEqual(["BENCH_BUILD", "BENCH_INCLUDE_DRAFTS"]);
  });
});
