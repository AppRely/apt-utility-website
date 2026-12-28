import { describe, expect, it } from "vitest";
import { getAnimalFocus } from "@/lib/animalFocus";

describe("getAnimalFocus", () => {
  const defaultView = {
    width: 800,
    height: 600,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    bboxScale: 1,
  };

  it("returns null for empty or non-finite coordinates and invalid view sizes", () => {
    expect(getAnimalFocus([], defaultView)).toBeNull();
    expect(getAnimalFocus([[NaN, 10], [20, Infinity]], defaultView)).toBeNull();
    expect(getAnimalFocus([[10, 20]], { ...defaultView, width: 0 })).toBeNull();
    expect(getAnimalFocus([[10, 20]], { ...defaultView, scale: 0 })).toBeNull();
  });

  it("centers on finite coordinates and clamps zoom within [1, 10]", () => {
    const focused = getAnimalFocus(
      [
        [100, 100],
        [120, 120],
      ],
      defaultView,
    );
    expect(focused).not.toBeNull();
    expect(focused!.zoom).toBeGreaterThanOrEqual(1);
    expect(focused!.zoom).toBeLessThanOrEqual(10);
    // Center of [100..120] is 110 -> stage center 400 - 110 * zoom
    expect(focused!.x).toBeCloseTo(400 - 110 * focused!.zoom, 5);
    expect(focused!.y).toBeCloseTo(300 - 110 * focused!.zoom, 5);
  });
});
