import { describe, expect, it } from "vitest";
import { getCoordinateDistance } from "@/lib/trajectoryLinking";

describe("getCoordinateDistance", () => {
  it("computes Euclidean distance between two points", () => {
    expect(getCoordinateDistance([0, 0], [3, 4])).toBe(5);
    expect(getCoordinateDistance([10, 20], [10, 20])).toBe(0);
  });

  it("returns null if either coordinate is missing", () => {
    expect(getCoordinateDistance(undefined, [1, 2])).toBeNull();
    expect(getCoordinateDistance([1, 2], undefined)).toBeNull();
  });
});
