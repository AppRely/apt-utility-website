import { describe, expect, it } from "vitest";
import { formatFileName } from "@/lib/utils/formatFileName";

describe("formatFileName", () => {
  it("returns '-' for empty input and leaves short names unchanged", () => {
    expect(formatFileName()).toBe("-");
    expect(formatFileName("")).toBe("-");
    expect(formatFileName("short_video.mp4")).toBe("short_video.mp4");
  });

  it("truncates long filenames while preserving extension", () => {
    const formatted = formatFileName("very_long_mouse_behavior_experiment_recording.mp4", 24);
    expect(formatted.endsWith("...mp4") || formatted.endsWith("....mp4")).toBe(true);
    expect(formatted.length).toBeLessThanOrEqual(24);
  });

  it("truncates names without extensions cleanly", () => {
    expect(formatFileName("abcdefghijklmnopqrstuvwxyz", 10)).toBe("abcdefghij...");
  });
});
