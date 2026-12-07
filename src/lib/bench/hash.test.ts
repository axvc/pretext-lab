import { describe, expect, it } from "vitest";
import { fnv1a64 } from "./hash";

describe("fnv1a64", () => {
  it("matches the published FNV-1a 64-bit test vectors", () => {
    expect(fnv1a64("")).toBe("fnv1a64:cbf29ce484222325");
    expect(fnv1a64("a")).toBe("fnv1a64:af63dc4c8601ec8c");
    expect(fnv1a64("foobar")).toBe("fnv1a64:85944171f73967e8");
  });

  it("is stable and sensitive to content", () => {
    expect(fnv1a64("lorem ipsum")).toBe(fnv1a64("lorem ipsum"));
    expect(fnv1a64("lorem ipsum")).not.toBe(fnv1a64("lorem ipsum "));
  });
});
