import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFrameData } from "@/lib/api/getFrameData";
import { getUniqueIds } from "@/lib/api/getTrajectoryTable";
import { getTrajectoryClipSuggestions } from "@/lib/api/getTrajectoryClipSuggestions";
import { getTrajectoryLinkingSuggestions } from "@/lib/api/getTrajectoryLinkingSuggestions";
import { getValidTrajectoryOverlap } from "@/lib/api/getValidTrajectoryOverlap";
import * as frameRangeApi from "@/lib/api/getFrameRangeData";

describe("remaining API query clients", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("getValidTrajectoryOverlap returns 0 when ranges do not intersect and counts valid overlapping frames", async () => {
    const disjoint = await getValidTrajectoryOverlap(
      1,
      { object_id: 1, start_frame: 0, end_frame: 5 },
      { object_id: 2, start_frame: 6, end_frame: 10 },
    );
    expect(disjoint).toEqual({
      overlapCount: 0,
      firstTrajectoryLength: 6,
      secondTrajectoryLength: 5,
    });

    vi.spyOn(frameRangeApi, "getFrameRangeData").mockResolvedValue({
      objects: [
        {
          object_id: 1,
          frames: [
            { frame_id: 5, coordinates: [[10, 20]] },
            { frame_id: 6, coordinates: [[12, 22]] },
            { frame_id: 7, coordinates: [] }, // ignored empty coordinates
          ],
        },
        {
          object_id: 2,
          frames: [
            { frame_id: 5, coordinates: [[30, 40]] },
            { frame_id: 7, coordinates: [[35, 45]] },
          ],
        },
      ],
    });

    const overlap = await getValidTrajectoryOverlap(
      1,
      { object_id: 1, start_frame: 0, end_frame: 8 },
      { object_id: 2, start_frame: 4, end_frame: 10 },
    );
    expect(overlap).toEqual({
      overlapCount: 1,
      firstTrajectoryLength: 9,
      secondTrajectoryLength: 7,
    });
  });

  it("getTrajectoryClipSuggestions returns data on success and throws on non-ok response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: "success",
          data: {
            project_id: 1,
            object_id: 3,
            analyzed_range: { start_frame: 0, end_frame: 20 },
            baseline_movement: 2.5,
            suggestions: [{ start_frame: 5, end_frame: 10, peak_frame: 7, score: 0.9, peak_movement: 15, reason: "jump" }],
          },
        }),
        { status: 200 },
      ),
    );
    const data = await getTrajectoryClipSuggestions(1, { object_id: 3, start_frame: 0, end_frame: 20 });
    expect(data.suggestions).toHaveLength(1);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "error", message: "Bad range" }), { status: 400 }),
    );
    await expect(
      getTrajectoryClipSuggestions(1, { object_id: 3, start_frame: 10, end_frame: 5 }),
    ).rejects.toThrow("Bad range");
  });

  it("getTrajectoryLinkingSuggestions returns suggestions and throws on failure", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ status: "success", data: { suggestions: [{ object_id: 9, score: 0.85 }] } }),
        { status: 200 },
      ),
    );
    const list = await getTrajectoryLinkingSuggestions(1, { object_id: 2, break_start: 10, break_end: 12 });
    expect(list).toEqual([{ object_id: 9, score: 0.85 }]);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Not found" }), { status: 404 }),
    );
    await expect(
      getTrajectoryLinkingSuggestions(1, { object_id: 2, break_start: 10, break_end: 12 }),
    ).rejects.toThrow("Not found");
  });

  it("getFrameData and getUniqueIds return JSON and throw on error", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ frame: 4 }), { status: 200 }))
      .mockResolvedValueOnce(new Response("err", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ unique_ids: [1, 2] }), { status: 200 }))
      .mockResolvedValueOnce(new Response("err", { status: 404 }));

    expect(await getFrameData(1, 4)).toEqual({ frame: 4 });
    await expect(getFrameData(1, 4)).rejects.toThrow("Failed to fetch frame data");

    expect(await getUniqueIds(1)).toEqual({ unique_ids: [1, 2] });
    await expect(getUniqueIds(1)).rejects.toThrow("Failed to fetch unique IDs");
  });
});
