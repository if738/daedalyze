import { describe, expect, it } from "vitest";
import { formatOffset, shortId } from "../src/format.ts";
import { duration } from "../src/screens/sessions/model.ts";

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();

describe("durations", () => {
  it("grow from seconds to days", () => {
    expect(duration(at(0), at(33))).toBe("33s");
    expect(duration(at(0), at(245))).toBe("4m 05s");
    expect(duration(at(0), at(2 * 3600 + 600))).toBe("2h 10m");
    // A resumed session spanning 452.5 hours.
    expect(duration(at(0), at(452 * 3600 + 32 * 60))).toBe("18d 20h");
    expect(duration(at(10), at(0))).toBeUndefined();
    expect(duration(null, at(0))).toBeUndefined();
  });

  it("offsets in a session too", () => {
    expect(formatOffset(at(0), at(12))).toBe("+12s");
    expect(formatOffset(at(0), at(3600 + 120))).toBe("+1h 02m");
    expect(formatOffset(at(0), at(2 * 86400 + 4 * 3600))).toBe("+2d 04h");
  });
});

describe("short ids", () => {
  it("keep enough to tell sessions apart, also behind a prefix", () => {
    expect(shortId("0f3c2a11-77aa-4b1e-9d1e-1c2d3e4f5a6b")).toBe("0f3c2a11");
    expect(shortId("ses_d466c76ceffeNwE8tP0jyqAiH3")).toBe("ses_d466c76c");
    expect(shortId("run-1")).toBe("run-1");
  });
});
