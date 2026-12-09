import { describe, expect, it } from "vitest";
import {
  BULK_BATCH_SIZE,
  BULK_BUDGET_FLOOR_MS,
  BULK_DEEP_COMFORT_MS,
  BULK_DEEP_TARGET_N,
  BULK_NON_CONVERGENCE_MS,
  BULK_SHALLOW_TARGET_N,
  chooseBulkSamplingTier,
  planBulkSampling,
  resolveBulkDurationBudget,
} from "./bulk-sampling";

describe("chooseBulkSamplingTier", () => {
  it("picks deep when 500 passes fit the budget", () => {
    const choice = chooseBulkSamplingTier({ estimatedPassMs: 5, budgetMs: 5000 });
    expect(choice).toEqual({ targetN: BULK_DEEP_TARGET_N, tier: "deep", fitsBudget: true });
    expect(choice.targetN).toBeGreaterThanOrEqual(500);
  });

  it("picks shallow when only 100 passes fit", () => {
    // 100 * 40 = 4000 <= 5000; 500 * 40 = 20000 > 5000
    const choice = chooseBulkSamplingTier({ estimatedPassMs: 40, budgetMs: 5000 });
    expect(choice).toEqual({
      targetN: BULK_SHALLOW_TARGET_N,
      tier: "shallow",
      fitsBudget: true,
    });
  });

  it("caps to floor(budget/pass) when shallow does not fit", () => {
    // 100 * 80 = 8000 > 5000 → fit 62
    const choice = chooseBulkSamplingTier({ estimatedPassMs: 80, budgetMs: 5000 });
    expect(choice.tier).toBe("capped");
    expect(choice.targetN).toBe(62);
    expect(choice.fitsBudget).toBe(true);
  });

  it("returns unknown and requests deep when cost cannot be verified", () => {
    for (const estimatedPassMs of [null, 0, -1, Number.NaN] as const) {
      const choice = chooseBulkSamplingTier({ estimatedPassMs, budgetMs: 60_000 });
      expect(choice.tier).toBe("unknown");
      expect(choice.targetN).toBe(BULK_DEEP_TARGET_N);
      expect(choice.fitsBudget).toBe(false);
    }
  });

  it("is driven by pass cost and budget, not by N alone", () => {
    // Same budget, different pass costs → different tiers (N is not an input).
    expect(chooseBulkSamplingTier({ estimatedPassMs: 2, budgetMs: 10_000 }).tier).toBe("deep");
    expect(chooseBulkSamplingTier({ estimatedPassMs: 50, budgetMs: 10_000 }).tier).toBe("shallow");
    expect(chooseBulkSamplingTier({ estimatedPassMs: 200, budgetMs: 10_000 }).tier).toBe("capped");
  });
});

describe("resolveBulkDurationBudget", () => {
  it("honours an explicit override below the 30 s stop", () => {
    expect(
      resolveBulkDurationBudget({
        paragraphCount: 10_000,
        estimatedPassMs: 100,
        overrideMs: 12_345,
      }),
    ).toBe(12_345);
  });

  it("clamps an override above the 30 s stop (AXV-758)", () => {
    expect(
      resolveBulkDurationBudget({
        paragraphCount: 10_000,
        estimatedPassMs: 100,
        overrideMs: 60_000,
      }),
    ).toBe(BULK_NON_CONVERGENCE_MS);
  });

  it("raises above the 5 s Exp 01 floor for large N but not past 30 s", () => {
    const ms = resolveBulkDurationBudget({
      paragraphCount: 1000,
      estimatedPassMs: null,
    });
    expect(ms).toBeGreaterThan(BULK_BUDGET_FLOOR_MS);
    expect(ms).toBeLessThanOrEqual(BULK_NON_CONVERGENCE_MS);
  });

  it("budgets for deep when the pass is cheap enough to finish in comfort", () => {
    const pass = 10;
    const ms = resolveBulkDurationBudget({ paragraphCount: 10, estimatedPassMs: pass });
    expect(ms).toBeGreaterThanOrEqual(Math.ceil(BULK_DEEP_TARGET_N * pass * 1.15));
    expect(ms).toBeLessThanOrEqual(BULK_DEEP_COMFORT_MS);
    expect(ms).toBeLessThanOrEqual(BULK_NON_CONVERGENCE_MS);
  });

  it("budgets for shallow when deep would exceed the comfort window, capped at 30 s", () => {
    const pass = 200; // deep = 500*200*1.15 = 115000 > 60s comfort
    const ms = resolveBulkDurationBudget({ paragraphCount: 100, estimatedPassMs: pass });
    const shallowNeed = Math.ceil(BULK_SHALLOW_TARGET_N * pass * 1.15);
    expect(ms).toBe(Math.min(shallowNeed, BULK_NON_CONVERGENCE_MS));
    expect(ms).toBeLessThan(Math.ceil(BULK_DEEP_TARGET_N * pass * 1.15));
  });

  it("never returns more than BULK_NON_CONVERGENCE_MS for a slow large-N pass", () => {
    // Smoke of PR #20 saw multi-minute raised budgets; AXV-758 caps at 30 s.
    const ms = resolveBulkDurationBudget({
      paragraphCount: 10_000,
      estimatedPassMs: 33_799,
    });
    expect(ms).toBe(BULK_NON_CONVERGENCE_MS);
  });
});

describe("planBulkSampling", () => {
  it("pairs a raised budget with a deep tier for a cheap pass", () => {
    const plan = planBulkSampling({ paragraphCount: 10, estimatedPassMs: 2 });
    expect(plan.tier).toBe("deep");
    expect(plan.targetN).toBe(BULK_DEEP_TARGET_N);
    expect(plan.maxDurationMs).toBeGreaterThanOrEqual(BULK_BUDGET_FLOOR_MS);
  });

  it("keeps batchSize policy constant at 1", () => {
    expect(BULK_BATCH_SIZE).toBe(1);
  });
});
