import { describe, expect, it } from "vitest";
import {
  DARK_VIDEO_COLORS,
  LIGHT_VIDEO_COLORS,
  getObjectColor,
} from "@/lib/objectColors";

describe("getObjectColor", () => {
  it("returns light theme colors by default and wraps around 24 colors", () => {
    expect(getObjectColor(0)).toBe(LIGHT_VIDEO_COLORS[0]);
    expect(getObjectColor(24)).toBe(LIGHT_VIDEO_COLORS[0]);
    expect(getObjectColor(-3)).toBe(LIGHT_VIDEO_COLORS[3]);
  });

  it("returns dark theme colors when requested", () => {
    expect(getObjectColor(1, "dark")).toBe(DARK_VIDEO_COLORS[1]);
    expect(getObjectColor(25, "dark")).toBe(DARK_VIDEO_COLORS[1]);
  });
});
