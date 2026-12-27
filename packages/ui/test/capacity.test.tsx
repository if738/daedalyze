// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CapacityBar, type CapacitySegment } from "../src/ui/CapacityBar.tsx";
import { foldSegments, isFold } from "../src/ui/capacityFold.ts";

afterEach(cleanup);

const item = (kind: string, i: number, tokens: number | null, more = {}): CapacitySegment => ({
  id: `${kind}-${i}`,
  label: `${kind} ${i}`,
  kind,
  tokens,
  ...more,
});
const many = (n: number, kind: string, tokens: number | null, more = {}) =>
  Array.from({ length: n }, (_, i) => item(kind, i, tokens, more));

describe("the items of the bar", () => {
  it("are drawn one by one while they are few", () => {
    const segments = [
      item("instruction", 0, 900),
      ...many(3, "skill", 5),
      item("mcpServer", 0, null),
    ];
    expect(foldSegments(segments, 1000)).toEqual({
      known: segments.slice(0, 4),
      unknown: segments.slice(4),
    });
  });

  it("are one segment per kind when they are many and small, dead weight apart", () => {
    const { known, unknown } = foldSegments(
      [
        item("instruction", 0, 6000),
        ...many(100, "skill", 20),
        ...many(18, "skill", 10, { dead: true }),
        ...many(30, "command", 8),
        ...many(12, "mcpServer", null),
        { ...item("base", 0, 500), base: true },
      ],
      8920,
    );
    expect(known.map((s) => [s.label, s.tokens, !!s.dead])).toEqual([
      ["instruction 0", 6000, false],
      ["100 skills", 2000, false],
      ["30 commands", 240, false],
      ["18 skills", 180, true],
      ["base 0", 500, false],
    ]);
    expect(unknown).toMatchObject([{ label: "12 MCP servers", tokens: null }]);
    expect(unknown.every(isFold)).toBe(true);
  });

  it("never outgrow the bar, also when all are of one size", () => {
    const { known } = foldSegments(many(60, "skill", 100), 6000);
    expect(known.length).toBeLessThanOrEqual(25);
    expect(known.reduce((n, s) => n + (s.tokens ?? 0), 0)).toBe(6000);
  });
});

describe("the bar", () => {
  it("names the largest, counts the others and leads a folded one to the list", () => {
    const onSelect = vi.fn();
    const onFold = vi.fn();
    render(
      <CapacityBar
        segments={[...many(12, "rule", 60), ...many(40, "skill", 2)]}
        onSelect={onSelect}
        onFold={onFold}
      />,
    );
    expect(screen.getByText("+4 smaller")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^40 skills, together 80 tokens/ }));
    expect(onFold).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^rule 0, 60 tokens/ }));
    expect(onSelect).toHaveBeenCalledWith("rule-0");
  });
});
