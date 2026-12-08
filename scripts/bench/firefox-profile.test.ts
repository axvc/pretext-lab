import { describe, expect, it } from "vitest";
import { userJs } from "./firefox-profile";

describe("userJs", () => {
  it("pins marionette port 2828 and disables updates", () => {
    const js = userJs();
    expect(js).toContain('user_pref("marionette.port", 2828);');
    expect(js).toContain('user_pref("app.update.disabledForTesting", true);');
    expect(js).toContain('user_pref("app.update.auto", false);');
  });
});
