import pako from "pako";
import { describe, expect, it, vi } from "vitest";
import { getTimelineData } from "@/lib/api/getTimelineData";
import { getFrameRangeData } from "@/lib/api/getFrameRangeData";
import { getUniqueIdsData } from "@/lib/api/getUniqueIdsData";
import { getNextBreak, NextBreakError } from "@/lib/api/getNextBreak";
import { getActiveObjectRange } from "@/lib/api/getObjectData";
import { getActivityLogs } from "@/lib/api/getActivityLogs";
import { exportActivityLogs } from "@/lib/api/exportActivityLogs";
import { getProjectList } from "@/lib/api/getProjectList";
import { getConfusionStatus } from "@/lib/api/getConfusionStatus";
import { getConfusionTable } from "@/lib/api/getConfusionTable";
import { recalculateConfusion } from "@/lib/api/recalculateConfusion";
import { getTrajectoryGaps } from "@/lib/api/getTrajectoryGaps";
import { getTrajectoryLengths } from "@/lib/api/getTrajectoryLengths";

describe("API query clients", () => {
  it("getTimelineData inflates zlib response and splits 400 multi-ID batches", async () => {
    const compressed = pako.deflate(JSON.stringify({ f: { "0": { "1": [10, 20] } } }));
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      // Initial multi-ID call returns 400
      .mockResolvedValueOnce({ ok: false, status: 400, statusText: "Bad Request" } as Response)
      // Individual retry for ID 1 succeeds
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: async () => compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength),
      } as Response)
      // Individual retry for ID 2 returns 400 (no frames in window)
      .mockResolvedValueOnce({ ok: false, status: 400, statusText: "Bad Request" } as Response);

    const res = await getTimelineData(1, 0, 10, [1, 2]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(res).toEqual({ f: { "0": { "1": [10, 20] } } });
  });

  it("getTimelineData returns null on AbortError", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));
    await expect(getTimelineData(1, 0, 10, [1])).resolves.toBeNull();
  });

  it("getFrameRangeData decodes hex + gzip payload", async () => {
    const payload = { objects: [{ object_id: 1, frames: [] }] };
    const compressed = pako.gzip(JSON.stringify(payload));
    const hex = Array.from(compressed)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ compressed: true, data: hex }),
    } as Response);

    await expect(getFrameRangeData(1, 0, 5)).resolves.toEqual(payload);
  });

  it("getUniqueIdsData enforces 251-frame cap and returns null on HTTP 429", async () => {
    await expect(getUniqueIdsData(1, 0, 300)).resolves.toBeNull();

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
    } as Response);
    await expect(getUniqueIdsData(1, 0, 100)).resolves.toBeNull();

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        status: "success",
        data: {
          project_id: 1,
          objects: [{ object_id: 5, start_frame: 0, end_frame: 4, N_frame: 5, trk_len: 5, start_coordinate: [0, 0], end_coordinate: [4, 4] }],
        },
      }),
    } as Response);
    const res = await getUniqueIdsData(1, 0, 100);
    expect(res?.data.objects[0].id).toBe(5);
  });

  it("getNextBreak throws NextBreakError(404) when boundaries are null", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ data: { object_id: 1, break_start: null, break_end: null } }),
    } as Response);

    await expect(getNextBreak(1, 1, 0)).rejects.toBeInstanceOf(NextBreakError);
  });

  it("getActiveObjectRange validates active integer bounds and other query endpoints resolve", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: "success", data: { object_id: 2, is_active: true, start_frame: 1, end_frame: 8 } }),
    } as Response);
    await expect(getActiveObjectRange(1, 2, 3)).resolves.toEqual({ object_id: 2, is_active: true, start_frame: 1, end_frame: 8 });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ status: "success", data: { logs: [] } }) } as Response);
    await expect(getActivityLogs(1)).resolves.toMatchObject({ status: "success" });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ status: "success", data: [] }) } as Response);
    await expect(getProjectList(1, 10)).resolves.toMatchObject({ status: "success" });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ status: "success", confusion_status: "COMPLETED" }) } as Response);
    await expect(getConfusionStatus(1)).resolves.toMatchObject({ confusion_status: "COMPLETED" });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ status: "success", data: { rows: [] } }) } as Response);
    await expect(getConfusionTable(1)).resolves.toMatchObject({ status: "success" });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ status: "success" }) } as Response);
    await expect(recalculateConfusion(1)).resolves.toMatchObject({ status: "success" });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ status: "success", data: { gaps: [] } }) } as Response);
    await expect(getTrajectoryGaps(1, 1)).resolves.toEqual({ gaps: [] });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ status: "success", data: { trajectories: [] } }) } as Response);
    await expect(getTrajectoryLengths(1, { ordering: "length_desc" })).resolves.toEqual({ trajectories: [] });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ "Content-Disposition": 'attachment; filename="audit.csv"' }),
      blob: async () => new Blob(["col1\nval1"]),
    } as unknown as Response);
    await expect(exportActivityLogs(1)).resolves.toBeUndefined();
  });
});
