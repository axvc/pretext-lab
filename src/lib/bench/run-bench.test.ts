import { describe, expect, it, vi } from "vitest";
import { runBench } from "./run-bench";

describe("runBench", () => {
  it("returns one timing per iteration when under maxDurationMs", async () => {
    const timings = await runBench(() => {}, {
      warmup: 5,
      iterations: 20,
      batchSize: 1,
      maxDurationMs: 5000,
    });
    expect(timings).toHaveLength(20);
    for (const t of timings) {
      expect(typeof t).toBe("number");
      expect(t).toBeGreaterThanOrEqual(0);
    }
  });

  it("invokes fn warmup + n times where n = timings.length", async () => {
    let calls = 0;
    const timings = await runBench(
      () => {
        calls += 1;
      },
      { warmup: 7, iterations: 13, batchSize: 1, maxDurationMs: 5000 },
    );
    expect(calls).toBe(7 + timings.length);
    expect(timings).toHaveLength(13);
  });

  it("awaits async functions", async () => {
    let resolved = 0;
    await runBench(
      async () => {
        await Promise.resolve();
        resolved += 1;
      },
      { warmup: 2, iterations: 5, batchSize: 1, maxDurationMs: 5000 },
    );
    expect(resolved).toBe(7);
  });

  it("exits early when maxDurationMs is exceeded", async () => {
    const timings = await runBench(
      () => new Promise((r) => setTimeout(r, 10)),
      { warmup: 0, iterations: 1000, batchSize: 1, maxDurationMs: 50 },
    );
    expect(timings.length).toBeLessThan(1000);
  });
});

describe("runBench (spec form)", () => {
  it("returns { setupMs, timings } and runs all phases in order", async () => {
    const order: string[] = [];
    let measureCalls = 0;

    const result = await runBench(
      {
        setup: () => {
          order.push("setup");
        },
        measure: () => {
          if (!order.includes("measure")) order.push("measure");
          measureCalls += 1;
        },
        teardown: () => {
          order.push("teardown");
        },
      },
      { warmup: 3, iterations: 5, batchSize: 1, maxDurationMs: 5000 },
    );

    expect(order).toEqual(["setup", "measure", "teardown"]);
    expect(measureCalls).toBe(3 + 5);
    expect(result.timings).toHaveLength(5);
    expect(typeof result.setupMs).toBe("number");
  });

  it("setupMs is null when no setup is provided", async () => {
    const result = await runBench(
      { measure: () => {} },
      { warmup: 1, iterations: 2, batchSize: 1, maxDurationMs: 5000 },
    );
    expect(result.setupMs).toBeNull();
    expect(result.timings).toHaveLength(2);
  });

  it("setupMs reflects the duration of setup only", async () => {
    const result = await runBench(
      {
        setup: () => new Promise<void>((resolve) => setTimeout(resolve, 50)),
        measure: () => {},
      },
      { warmup: 0, iterations: 2, batchSize: 1, maxDurationMs: 5000 },
    );
    expect(result.setupMs).not.toBeNull();
    expect(result.setupMs as number).toBeGreaterThanOrEqual(40);
  });

  it("calls teardown exactly once even when iterations early-exit", async () => {
    let teardownCalls = 0;
    const result = await runBench(
      {
        measure: () => new Promise<void>((resolve) => setTimeout(resolve, 5)),
        teardown: () => {
          teardownCalls += 1;
        },
      },
      { warmup: 0, iterations: 1000, batchSize: 1, maxDurationMs: 30 },
    );
    expect(teardownCalls).toBe(1);
    expect(result.timings.length).toBeLessThan(1000);
  });

  it("runs afterSample outside each timed sample", async () => {
    const order: string[] = [];
    let clock = 0;
    await runBench(
      {
        measure: () => {
          order.push("measure");
          clock += 10;
          return 1;
        },
        afterSample: () => {
          order.push("after");
          clock += 100; // would inflate timings if included
        },
      },
      {
        warmup: 0,
        iterations: 3,
        batchSize: 1,
        maxDurationMs: 5000,
        sampleCostMs: 1,
        now: () => clock,
      },
    );
    expect(order).toEqual(["measure", "after", "measure", "after", "measure", "after"]);
  });

  it("yieldBetweenSamples does not change per-sample timings", async () => {
    let clock = 0;
    const result = await runBench(
      {
        measure: () => {
          clock += 10;
        },
      },
      {
        warmup: 0,
        iterations: 4,
        batchSize: 1,
        maxDurationMs: 5000,
        sampleCostMs: 1,
        yieldBetweenSamples: true,
        now: () => clock,
      },
    );
    expect(result.timings).toEqual([10, 10, 10, 10]);
  });

  it("maxDurationMs ignores afterSample wall; shouldStopWall still stops", async () => {
    let clock = 0;
    const withoutWallStop = await runBench(
      {
        measure: () => {
          clock += 5;
        },
        afterSample: () => {
          clock += 50;
        },
      },
      {
        warmup: 0,
        iterations: 20,
        batchSize: 1,
        maxDurationMs: 100,
        sampleCostMs: 5,
        now: () => clock,
      },
    );
    // 20 × 5 ms timed = 100 ms; afterSample wall is 1000 ms and must not truncate.
    expect(withoutWallStop.truncated).toBe(false);
    expect(withoutWallStop.timings).toHaveLength(20);

    clock = 0;
    const withWallStop = await runBench(
      {
        measure: () => {
          clock += 5;
        },
        afterSample: () => {
          clock += 50;
        },
      },
      {
        warmup: 0,
        iterations: 20,
        batchSize: 1,
        maxDurationMs: 100,
        sampleCostMs: 5,
        now: () => clock,
        shouldStopWall: () => clock >= 80,
      },
    );
    expect(withWallStop.truncated).toBe(true);
    expect(withWallStop.timings.length).toBeLessThan(20);
    expect(withWallStop.timings.length).toBeGreaterThan(0);
  });
});

describe("runBench (batched timing)", () => {
  it("timings.length equals iterations regardless of batchSize", async () => {
    const result = await runBench(
      { measure: () => {} },
      { warmup: 0, iterations: 8, batchSize: 50, maxDurationMs: 5000, sampleCostMs: 1 },
    );
    expect(result.timings).toHaveLength(8);
  });

  it("total measure calls = warmup + estimate batch (when needed) + iterations × batchSize", async () => {
    let calls = 0;
    await runBench(
      { measure: () => { calls++; } },
      { warmup: 3, iterations: 4, batchSize: 10, maxDurationMs: 5000, sampleCostMs: 1 },
    );
    // sampleCostMs set → no extra estimate batch
    expect(calls).toBe(3 + 4 * 10);
  });

  it("runs one estimate batch when warmup < batchSize and cost is not explicit", async () => {
    let calls = 0;
    await runBench(
      { measure: () => { calls++; } },
      { warmup: 5, iterations: 2, batchSize: 10, maxDurationMs: 60_000, allowTruncation: true },
    );
    // 5 warmup + 10 estimate + 2×10 timed
    expect(calls).toBe(5 + 10 + 20);
  });
});

describe("runBench (truncated flag)", () => {
  it("is false when all iterations complete", async () => {
    const result = await runBench(
      { measure: () => {} },
      { warmup: 0, iterations: 5, batchSize: 1, maxDurationMs: 5000, sampleCostMs: 1 },
    );
    expect(result.truncated).toBe(false);
    expect(result.timings).toHaveLength(5);
  });

  it("is true when maxDurationMs stops the loop before `iterations`", async () => {
    const result = await runBench(
      { measure: () => new Promise<void>((resolve) => setTimeout(resolve, 5)) },
      { warmup: 0, iterations: 1000, batchSize: 1, maxDurationMs: 30, sampleCostMs: 1 },
    );
    expect(result.truncated).toBe(true);
    expect(result.timings.length).toBeLessThan(1000);
  });
});

describe("runBench (duration budget)", () => {
  it("refuses to start timing when allowTruncation is false and injected cost cannot fit", async () => {
    await expect(
      runBench(
        { measure: () => {} },
        {
          warmup: 0,
          iterations: 50,
          batchSize: 1000,
          maxDurationMs: 5000,
          allowTruncation: false,
          sampleCostMs: 270,
          cellKey: "dom-5000",
        },
      ),
    ).rejects.toThrow(/dom-5000.*fits only n=18/);
  });

  it("calls onBudget before the timed loop", async () => {
    const events: string[] = [];
    await runBench(
      {
        measure: () => {
          events.push("measure");
        },
      },
      {
        warmup: 0,
        iterations: 2,
        batchSize: 1,
        maxDurationMs: 5000,
        allowTruncation: true,
        sampleCostMs: 270,
        budgetRequestedN: 50,
        cellKey: "dom-5000",
        onBudget: (a) => {
          events.push(`budget:${a.status}`);
        },
      },
    );
    expect(events[0]).toBe("budget:would_truncate");
    expect(events.slice(1).every((e) => e === "measure")).toBe(true);
  });

  it("attaches a budget warning but still times when truncation is allowed", async () => {
    const result = await runBench(
      { measure: () => {} },
      {
        warmup: 0,
        iterations: 50,
        batchSize: 1000,
        maxDurationMs: 5000,
        allowTruncation: true,
        estimateBatchWallMs: [270, 270, 270],
        cellKey: "dom-5000",
      },
    );
    expect(result.budget?.wouldTruncate).toBe(true);
    expect(result.budget?.fitN).toBe(18);
    expect(result.timings.length).toBeGreaterThan(0);
  });

  it("treats a coarse timer that rounds batch walls to 0 as cannot verify", async () => {
    // 1 ms resolution: each 0.3 ms op advances a float clock, but now() floors to ms.
    let t = 0;
    const coarseNow = () => Math.floor(t);
    const onBudget = vi.fn();

    await expect(
      runBench(
        {
          measure: () => {
            t += 0.3;
          },
        },
        {
          warmup: 0,
          iterations: 50,
          batchSize: 1,
          maxDurationMs: 5000,
          allowTruncation: false,
          cellKey: "dom-10",
          now: coarseNow,
          onBudget,
        },
      ),
    ).rejects.toThrow(/cannot verify/);

    expect(onBudget).toHaveBeenCalled();
    expect(onBudget.mock.calls[0]![0].status).toBe("unknown");
  });

  it("with a coarse 1 ms timer, a full batch of 1000×0.3 ms ops yields a positive sample cost", async () => {
    let t = 0;
    const coarseNow = () => Math.floor(t);
    const result = await runBench(
      {
        measure: () => {
          t += 0.3;
        },
      },
      {
        warmup: 0,
        iterations: 2,
        batchSize: 1000,
        maxDurationMs: 60_000,
        allowTruncation: true,
        cellKey: "dom-5000",
        now: coarseNow,
      },
    );
    // 1000 * 0.3 = 300 ms wall; floor(300)-floor(0) = 300
    expect(result.budget?.sampleMs).toBe(300);
    expect(result.budget?.status).toBe("ok");
  });

  it("refuses when warmup=0 leaves no estimate and allowTruncation is false with injected null cost", async () => {
    await expect(
      runBench(
        { measure: () => {} },
        {
          warmup: 0,
          iterations: 50,
          batchSize: 10,
          maxDurationMs: 5000,
          allowTruncation: false,
          sampleCostMs: 0,
          cellKey: "dom-5000",
        },
      ),
    ).rejects.toThrow(/cannot verify/);
  });
});
