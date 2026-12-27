// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyButton } from "../src/components.tsx";
import { clock, shortDateTime, shortDay } from "../src/labels.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("copying", () => {
  it("says that it was done, or that the browser refused", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValueOnce();
    render(<CopyButton text="x" what="command" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect((await screen.findByRole("button", { name: "Copied" })).textContent).toBe("Copied");
    write.mockRejectedValueOnce(new Error("not allowed"));
    fireEvent.click(screen.getByRole("button", { name: "Copied" }));
    expect(await screen.findByRole("button", { name: "Could not copy" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("the browser refused");
  });
});

describe("a date", () => {
  it("has the year once the day and the month could be of another one", () => {
    vi.spyOn(clock, "now").mockReturnValue(new Date(2026, 0, 5, 12).getTime());
    expect(shortDay(new Date(2025, 11, 2, 10).toISOString())).toBe("Dec 2");
    expect(shortDay(new Date(2024, 11, 2, 10).toISOString())).toBe("Dec 2, 2024");
    expect(shortDateTime(new Date(2024, 11, 2, 10, 5).toISOString())).toBe("Dec 2, 2024, 10:05");
    expect(shortDay(null)).toBe("—");
  });
});
