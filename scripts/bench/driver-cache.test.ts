import { describe, expect, it } from "vitest";
import {
  cachedChromedriverPath,
  cachedGeckodriverPath,
  chooseChromedriverBuildId,
  driversCacheDir,
  parseDriverMajorFromOutput,
  parseMajorVersion,
} from "./driver-cache";

describe("parseMajorVersion", () => {
  it("reads the leading major", () => {
    expect(parseMajorVersion("158.0.1")).toBe("158");
    expect(parseMajorVersion(" 27.0.1\n")).toBe("27");
    expect(parseMajorVersion("nope")).toBeNull();
  });
});

describe("parseDriverMajorFromOutput", () => {
  it("parses chromedriver and geckodriver --version lines", () => {
    expect(parseDriverMajorFromOutput("ChromeDriver 158.0.1.123")).toBe("158");
    expect(parseDriverMajorFromOutput("geckodriver 0.37.1")).toBe("0");
  });
});

describe("chooseChromedriverBuildId", () => {
  it("uses the exact Chrome version when that build is available", () => {
    expect(chooseChromedriverBuildId("158.0.6533.72", true)).toEqual({
      buildId: "158.0.6533.72",
      fallbackToMajor: false,
    });
  });

  it("falls back to the major milestone when the exact build is missing", () => {
    expect(chooseChromedriverBuildId("158.0.6533.72", false)).toEqual({
      buildId: "158",
      fallbackToMajor: true,
    });
  });

  it("rejects an unparseable Chrome version", () => {
    expect(() => chooseChromedriverBuildId("not-a-version", true)).toThrow(/unparseable/i);
  });
});

describe("cache paths", () => {
  it("resolve under ~/.cache/pretext-lab/drivers", () => {
    expect(driversCacheDir("/tmp/home")).toBe("/tmp/home/.cache/pretext-lab/drivers");
    expect(cachedChromedriverPath("/tmp/home")).toBe(
      "/tmp/home/.cache/pretext-lab/drivers/chromedriver",
    );
    expect(cachedGeckodriverPath("/tmp/home")).toBe(
      "/tmp/home/.cache/pretext-lab/drivers/geckodriver",
    );
  });
});
