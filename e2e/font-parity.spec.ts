import { expect, test } from "@playwright/test";
import {
  BENCH_DOM_TYPOGRAPHY_RESET,
  BENCH_FONT,
  BENCH_FONT_SAMPLE,
} from "../src/lib/bench/font";
import { waitForBenchApi } from "./helpers";

/**
 * Chromium smoke: after the self-hosted Inter gate, DOM width of a sample string
 * must match canvas measureText within 0.5 px (inherited feature settings reset).
 */
test("DOM and canvas Inter widths match within 0.5px (Chromium)", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "parity gate is Chromium-only");

  await page.goto("/experiments/01-single-measurement");
  await waitForBenchApi(page);

  const result = await page.evaluate(
    async ({ font, sample, reset }) => {
      await document.fonts.load(font, sample);
      if (!document.fonts.check(font, sample)) {
        return { ok: false as const, reason: "font-unresolved" };
      }

      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) return { ok: false as const, reason: "no-2d-context" };
      ctx.font = font;
      const canvasWidth = ctx.measureText(sample).width;

      const el = document.createElement("span");
      el.textContent = sample;
      Object.assign(el.style, {
        font,
        whiteSpace: "nowrap",
        position: "absolute",
        visibility: "hidden",
        left: "-9999px",
        top: "0",
        padding: "0",
        margin: "0",
        border: "0",
        ...reset,
      });
      document.body.appendChild(el);
      const domWidth = el.getBoundingClientRect().width;
      el.remove();

      const serif = (() => {
        ctx.font = "16px serif";
        return ctx.measureText(sample).width;
      })();

      return {
        ok: true as const,
        canvasWidth,
        domWidth,
        serifWidth: serif,
        delta: Math.abs(canvasWidth - domWidth),
      };
    },
    { font: BENCH_FONT, sample: `${BENCH_FONT_SAMPLE} aaaa aaaa`, reset: BENCH_DOM_TYPOGRAPHY_RESET },
  );

  expect(result.ok, "reason" in result ? result.reason : "ok").toBe(true);
  if (!result.ok) return;
  // Self-hosted Inter must not collapse to the serif fallback.
  expect(result.canvasWidth).not.toBe(result.serifWidth);
  expect(result.delta).toBeLessThanOrEqual(0.5);
  console.log(
    `font parity: dom=${result.domWidth} canvas=${result.canvasWidth} delta=${result.delta} serif=${result.serifWidth}`,
  );
});
