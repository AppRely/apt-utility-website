import { describe, expect, it } from "vitest";
import { formatToIST, getISTDateTimeParts } from "@/lib/utils/formatDateTime";

describe("formatDateTime", () => {
  it("formats UTC ISO timestamps into Asia/Kolkata (IST)", () => {
    // 2026-01-15T10:30:00Z -> 16:00:00 IST on 15/01/2026
    expect(getISTDateTimeParts("2026-01-15T10:30:00Z")).toEqual({
      date: "15/01/2026",
      time: "16:00:00",
    });
    expect(formatToIST("2026-01-15T10:30:00Z")).toBe("15/01/2026 16:00:00");
  });

  it("handles invalid or nullish values gracefully", () => {
    expect(getISTDateTimeParts("not-a-date")).toBeNull();
    expect(getISTDateTimeParts(null)).toBeNull();
    expect(formatToIST(undefined)).toBe("—");
  });
});
