import { expect, test } from "@playwright/test";
import { BENCH_FONT_SAMPLE } from "../src/lib/bench/font";
import { waitForBenchApi } from "./helpers";

/**
 * After the self-hosted Inter gate, DOM width of a sample string must match
 * canvas measureText within 0.5 px. Uses window.__bench.probeTextWidths, which
 * goes through ensureBenchFont and the same DOM/canvas helpers as the strategies.
 */
test("DOM and canvas Inter widths match within 0.5px", async ({ page }) => {
  await page.goto("/experiments/01-single-measurement");
  await waitForBenchApi(page);

  const sample = `${BENCH_FONT_SAMPLE} aaaa aaaa`;
  const result = await page.evaluate(async (text) => {
    const api = window.__bench;
    if (!api?.probeTextWidths) return { ok: false as const, reason: "probeTextWidths missing" };
    try {
      const widths = await api.probeTextWidths(text);
      return { ok: true as const, ...widths };
    } catch (error) {
      return {
        ok: false as const,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }, sample);

  expect(result.ok, "reason" in result ? result.reason : "ok").toBe(true);
  if (!result.ok) return;
  expect(result.canvas).not.toBe(result.serif);
  expect(result.canvas).not.toBe(result.sans);
  expect(result.delta).toBeLessThanOrEqual(0.5);
  console.log(
    `font parity: dom=${result.dom} canvas=${result.canvas} delta=${result.delta} serif=${result.serif}`,
  );
});
