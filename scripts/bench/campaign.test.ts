import { describe, expect, it } from "vitest";
import { planCampaign } from "./campaign";

describe("planCampaign", () => {
  it("includes every (browser, repeat) pair", () => {
    const slots = planCampaign(["chrome", "firefox", "safari"], 2, 1);
    expect(slots).toHaveLength(6);
    for (const browser of ["chrome", "firefox", "safari"] as const) {
      expect(slots.filter((s) => s.browser === browser).map((s) => s.repeat).sort()).toEqual([1, 2]);
    }
  });

  it("is deterministic for the same seed and differs across seeds", () => {
    const a = planCampaign(["chrome", "firefox", "safari"], 3, 42);
    const b = planCampaign(["chrome", "firefox", "safari"], 3, 42);
    const c = planCampaign(["chrome", "firefox", "safari"], 3, 43);
    expect(a).toEqual(b);
    expect(a.map((s) => `${s.browser}:${s.repeat}`).join(",")).not.toEqual(
      c.map((s) => `${s.browser}:${s.repeat}`).join(","),
    );
  });
});
