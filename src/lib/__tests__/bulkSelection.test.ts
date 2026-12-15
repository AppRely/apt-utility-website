import { describe, expect, it, vi } from "vitest";
import {
  coordinatesInsideRectangle,
  getBulkTrajectoryRejectionReason,
  isBulkTrajectoryInside,
} from "@/lib/bulkSelection";
import * as frameRangeApi from "@/lib/api/getFrameRangeData";

describe("coordinatesInsideRectangle", () => {
  const rect = { left: 10, right: 50, top: 20, bottom: 80 };

  it("returns true when all coordinates are inside or on boundaries", () => {
    expect(
      coordinatesInsideRectangle(
        [
          [10, 20],
          [30, 45],
          [50, 80],
        ],
        rect,
      ),
    ).toBe(true);
  });

  it("returns false for empty arrays, out-of-bounds points, or non-finite values", () => {
    expect(coordinatesInsideRectangle([], rect)).toBe(false);
    expect(coordinatesInsideRectangle([[9.9, 20]], rect)).toBe(false);
    expect(coordinatesInsideRectangle([[50, 81]], rect)).toBe(false);
    expect(coordinatesInsideRectangle([[NaN, 30]], rect)).toBe(false);
  });
});

describe("getBulkTrajectoryRejectionReason / isBulkTrajectoryInside", () => {
  const rect = { left: 0, right: 100, top: 0, bottom: 100 };

  it("accepts trajectory when endpoints and all frames stay inside rectangle", async () => {
    vi.spyOn(frameRangeApi, "getFrameRangeData").mockResolvedValue({
      objects: [
        {
          object_id: 7,
          frames: [
            { frame_id: 1, coordinates: [[10, 10]] },
            { frame_id: 2, coordinates: [[20, 20]] },
            { frame_id: 3, coordinates: [[30, 30]] },
          ],
        },
      ],
    });

    const ok = await isBulkTrajectoryInside(
      1,
      { object_id: 7, start_frame: 1, end_frame: 3 },
      rect,
    );
    expect(ok).toBe(true);
  });

  it("rejects when a frame leaves the rectangle or endpoint data is missing", async () => {
    const spy = vi.spyOn(frameRangeApi, "getFrameRangeData").mockResolvedValue({
      objects: [
        {
          object_id: 7,
          frames: [
            { frame_id: 1, coordinates: [[10, 10]] },
            { frame_id: 3, coordinates: [[150, 10]] },
          ],
        },
      ],
    });

    await expect(
      getBulkTrajectoryRejectionReason(1, { object_id: 7, start_frame: 1, end_frame: 3 }, rect),
    ).resolves.toBe("Trajectory leaves the selection rectangle.");

    spy.mockResolvedValue({
      objects: [
        {
          object_id: 7,
          frames: [{ frame_id: 1, coordinates: [[10, 10]] }],
        },
      ],
    });
    await expect(
      getBulkTrajectoryRejectionReason(1, { object_id: 7, start_frame: 1, end_frame: 3 }, rect),
    ).resolves.toBe("Trajectory data is incomplete or unavailable.");
  });
});
