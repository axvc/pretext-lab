import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BENCH_FONT,
  BENCH_FONT_SAMPLE,
  FONT_UNRESOLVED,
  INTER_FONT_SHA256,
  INTER_FONT_SOURCE,
  INTER_FONT_VERSION,
  benchFontHostFields,
  ensureBenchFont,
  normalizeFontFamily,
} from "./font";

describe("self-hosted Inter constants", () => {
  it("pins version 4.1 and matches the committed woff2 SHA-256", () => {
    expect(INTER_FONT_VERSION).toBe("4.1");
    expect(INTER_FONT_SOURCE).toBe("self-hosted");
    const file = path.join(process.cwd(), "public/fonts/inter/Inter-Regular.woff2");
    const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
    expect(hash).toBe(INTER_FONT_SHA256);
  });

  it("builds structured host.font fields for run records", () => {
    const widths = { inter: 200, serif: 180, sans: 190, mono: 170 };
    expect(benchFontHostFields(true, widths)).toEqual({
      requested: "Inter",
      resolved: true,
      source: "self-hosted",
      version: "4.1",
      sha256: INTER_FONT_SHA256,
      widths,
    });
  });

  it("normalizes quoted font-family tokens", () => {
    expect(normalizeFontFamily('"Inter"')).toBe("Inter");
    expect(normalizeFontFamily("Inter")).toBe("Inter");
  });
});

describe("ensureBenchFont", () => {
  it("throws font-unresolved when document.fonts is unavailable (Node)", async () => {
    expect(typeof document === "undefined" || !("fonts" in document)).toBe(true);
    await expect(ensureBenchFont(BENCH_FONT, BENCH_FONT_SAMPLE)).rejects.toThrow(FONT_UNRESOLVED);
  });
});
