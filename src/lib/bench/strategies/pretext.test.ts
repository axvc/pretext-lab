import { describe, it, expect } from "vitest";
import * as pretext from "@chenglou/pretext";

describe("@chenglou/pretext 1.0 API surface used by the lab", () => {
  it("exports the functions we depend on", () => {
    expect(typeof pretext.prepare).toBe("function");
    expect(typeof pretext.layout).toBe("function");
    expect(typeof pretext.clearCache).toBe("function");
  });
});
