import { describe, expect, it } from "vitest";
import { DASH_ARRAY_BY_STYLE, dashArrayFor } from "./style";

describe("dashArrayFor", () => {
  it("returns undefined for solid lines", () => {
    expect(dashArrayFor("solid")).toBeUndefined();
  });

  it("maps each patterned style to the shared dash array", () => {
    expect(dashArrayFor("dashed")).toBe(DASH_ARRAY_BY_STYLE.dashed);
    expect(dashArrayFor("dotted")).toBe(DASH_ARRAY_BY_STYLE.dotted);
    expect(dashArrayFor("dashdot")).toBe(DASH_ARRAY_BY_STYLE.dashdot);
  });
});
