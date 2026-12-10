import { describe, expect, it, vi } from "vitest";
import { bulkLinkObjects } from "@/lib/api/bulkLinkObjects";
import { linkObjects } from "@/lib/api/linkObjects";
import { clipObject } from "@/lib/api/clipObject";
import { breakObjects } from "@/lib/api/breakObjects";
import { bulkDeleteObjects, objectDelete } from "@/lib/api/objectDelete";
import { swapObjects } from "@/lib/api/swapObjects";
import { interpolateTrajectory } from "@/lib/api/interpolateTrajectory";
import { interpolateAllTrajectories } from "@/lib/api/interpolateAllTrajectories";
import { redoAction, undoAction } from "@/lib/api/undoRedo";
import { createProject } from "@/lib/api/createProject";
import { deleteProject } from "@/lib/api/deleteProject";
import { exportTrk } from "@/lib/api/exportTrk";
import * as objectDataApi from "@/lib/api/getObjectData";

function mockFetchOnce(body: unknown, ok = true, status = 200) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response);
}

describe("API mutation clients", () => {
  it("bulkLinkObjects validates >=2 unique objects, fetches active ranges, and computes interpolationRange", async () => {
    await expect(bulkLinkObjects(1, [{ object_id: 1, start_frame: 0, end_frame: 5 }])).rejects.toThrow(
      "Select at least two different objects.",
    );

    vi.spyOn(objectDataApi, "getActiveObjectRange")
      .mockResolvedValueOnce({ object_id: 1, start_frame: 0, end_frame: 5, is_active: true })
      .mockResolvedValueOnce({ object_id: 2, start_frame: 6, end_frame: 12, is_active: true });

    const fetchSpy = mockFetchOnce({
      status: "success",
      data: { master_object_id: 1, start_frame: 0, end_frame: 12, merged_object_ids: [2], deactivated_object_ids: [2] },
    });

    const result = await bulkLinkObjects(10, [
      { object_id: 1, start_frame: 0, end_frame: 5 },
      { object_id: 2, start_frame: 6, end_frame: 12 },
    ]);

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/videos/10/link-objects/"),
      expect.objectContaining({ method: "PUT" }),
    );
    expect(result.interpolationRange).toEqual({ start_frame: 0, end_frame: 12 });
  });

  it("bulkLinkObjects parses overlap errors from backend 400 payload", async () => {
    vi.spyOn(objectDataApi, "getActiveObjectRange")
      .mockResolvedValueOnce({ object_id: 1, start_frame: 0, end_frame: 10, is_active: true })
      .mockResolvedValueOnce({ object_id: 2, start_frame: 8, end_frame: 15, is_active: true });

    mockFetchOnce(
      { overlaps: [{ object_1_id: 1, object_2_id: 2, overlap_start: 8, overlap_end: 10 }] },
      false,
      400,
    );

    await expect(
      bulkLinkObjects(10, [
        { object_id: 1, start_frame: 0, end_frame: 10 },
        { object_id: 2, start_frame: 8, end_frame: 15 },
      ]),
    ).rejects.toThrow("ID 1 / ID 2: frames 8–10");
  });

  it("linkObjects, clipObject, breakObjects, swapObjects send expected payloads", async () => {
    vi.spyOn(objectDataApi, "getActiveObjectRange")
      .mockResolvedValueOnce({ object_id: 1, start_frame: 0, end_frame: 5, is_active: true })
      .mockResolvedValueOnce({ object_id: 2, start_frame: 6, end_frame: 10, is_active: true });
    mockFetchOnce({ status: "success" });
    await expect(
      linkObjects(1, { object_1_id: 1, object_1_start: 0, object_1_end: 5, object_2_id: 2, object_2_start: 6, object_2_end: 10, operation: "link" }),
    ).resolves.toEqual({ status: "success" });

    mockFetchOnce({ status: "success", new_object_id: 3 });
    await expect(clipObject(1, { object_id: 1, start_frame: 2, end_frame: 4 })).resolves.toMatchObject({
      new_object_id: 3,
    });

    const fd = new FormData();
    fd.append("object_id", "1");
    fd.append("break_frame", "3");
    mockFetchOnce({ status: "success" });
    await expect(breakObjects(1, fd, "before")).resolves.toEqual({ status: "success" });

    mockFetchOnce({ status: "success" });
    await expect(swapObjects(1, fd)).resolves.toEqual({ status: "success" });
  });

  it("objectDelete and bulkDeleteObjects normalize deleted_object_ids", async () => {
    const fd = new FormData();
    mockFetchOnce({ status: "success" });
    await expect(objectDelete(1, fd)).resolves.toEqual({ status: "success" });

    mockFetchOnce({ status: "success", message: "ok", data: { "Deleted_object id": ["1", "2"] } });
    const bulkRes = await bulkDeleteObjects(1, [1, 2]);
    expect(bulkRes.data.deleted_object_ids).toEqual([1, 2]);
  });

  it("interpolateTrajectory, interpolateAllTrajectories, undoAction, redoAction, create/delete/export work", async () => {
    mockFetchOnce({ status: "success" });
    await expect(interpolateTrajectory(1, { object_id: 1, start_frame: 0, end_frame: 4 })).resolves.toEqual({
      status: "success",
    });

    mockFetchOnce({
      status: "success",
      data: {
        total_trajectories_found: 2,
        total_trajectories_processed: 2,
        total_trajectories_modified: 1,
        total_gaps_filled: 1,
        total_frames_created: 2,
        skipped: [],
        success: true,
      },
    });
    const interpAll = await interpolateAllTrajectories(1);
    expect(interpAll.data.total_frames_created).toBe(2);

    mockFetchOnce({ status: "success" });
    await expect(undoAction(1)).resolves.toEqual({ status: "success" });
    mockFetchOnce({ status: "success" });
    await expect(redoAction(1)).resolves.toEqual({ status: "success" });

    mockFetchOnce({ status: "success", data: { project_id: 9 } });
    await expect(createProject(new FormData())).resolves.toMatchObject({ status: "success" });

    mockFetchOnce({ status: "success" });
    await expect(deleteProject(9)).resolves.toEqual({ status: "success" });

    mockFetchOnce({ status: "success", data: { trk_version: 1 } });
    await expect(exportTrk(9)).resolves.toMatchObject({ status: "success" });
  });
});
