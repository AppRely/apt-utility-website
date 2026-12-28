import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBulkLinkStore } from "@/store/bulkLinkStore";
import * as objectDataApi from "@/lib/api/getObjectData";
import * as bulkSelectionLib from "@/lib/bulkSelection";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useBulkLinkStore", () => {
  beforeEach(() => {
    useBulkLinkStore.getState().reset();
  });

  it("initializes, captures interval, and resets cleanly", () => {
    const store = useBulkLinkStore.getState();
    store.start(42, "link");
    expect(useBulkLinkStore.getState().active).toBe(true);
    expect(useBulkLinkStore.getState().projectId).toBe(42);

    store.armCapture({ left: 0, right: 100, top: 0, bottom: 100 });
    store.beginCapture(10);
    expect(useBulkLinkStore.getState().capturePhase).toBe("capturing");

    store.captureBoundary(25);
    expect(useBulkLinkStore.getState().capturePhase).toBe("ready");
    expect(useBulkLinkStore.getState().captureEnd).toBe(25);

    store.reset();
    expect(useBulkLinkStore.getState().active).toBe(false);
    expect(useBulkLinkStore.getState().projectId).toBeNull();
  });

  it("selects non-overlapping tracks and rejects overlapping trajectories in link mode", async () => {
    vi.spyOn(objectDataApi, "getActiveObjectRange").mockImplementation(async (_pid, id) => {
      if (id === 1) return { object_id: 1, start_frame: 0, end_frame: 10, is_active: true };
      if (id === 2) return { object_id: 2, start_frame: 12, end_frame: 20, is_active: true };
      return { object_id: 3, start_frame: 15, end_frame: 25, is_active: true };
    });
    vi.spyOn(bulkSelectionLib, "getBulkTrajectoryRejectionReason").mockResolvedValue(null);

    const store = useBulkLinkStore.getState();
    store.start(1, "link");
    store.armCapture({ left: 0, right: 100, top: 0, bottom: 100 });
    store.beginCapture(0);
    store.captureBoundary(30);

    await store.select(1, 1, 5, "rectangle");
    await store.select(1, 2, 15, "rectangle");
    expect(useBulkLinkStore.getState().objects.map((o) => o.object_id)).toEqual([1, 2]);

    // Selecting object 3 (15-25) overlaps object 2 (12-20) -> rejected with overlap error
    await store.select(1, 3, 18, "rectangle");
    const state = useBulkLinkStore.getState();
    expect(state.objects.map((o) => o.object_id)).toEqual([1, 2]);
    expect(state.rejected).toContain(3);
    expect(state.error).toContain("overlaps");
  });

  it("ignores stale async select resolution after generation resets (out-of-order race)", async () => {
    const reqA = deferred<{ object_id: number; start_frame: number; end_frame: number; is_active: true }>();
    vi.spyOn(objectDataApi, "getActiveObjectRange").mockReturnValueOnce(reqA.promise);
    vi.spyOn(bulkSelectionLib, "getBulkTrajectoryRejectionReason").mockResolvedValue(null);

    const store = useBulkLinkStore.getState();
    store.start(1, "delete");
    store.armCapture();
    store.beginCapture(0);
    store.captureBoundary(50);

    const pendingA = store.select(1, 99, 5, "manual");
    // Reset and start a fresh session before Request A resolves
    useBulkLinkStore.getState().reset();
    useBulkLinkStore.getState().start(2, "delete");

    reqA.resolve({ object_id: 99, start_frame: 0, end_frame: 10, is_active: true });
    await pendingA;

    const latest = useBulkLinkStore.getState();
    expect(latest.projectId).toBe(2);
    expect(latest.objects).toEqual([]);
  });

  it("supports remove, addRejectedToSelected, queueCandidates, updateCaptureFrame, and finishCapture", async () => {
    vi.spyOn(objectDataApi, "getActiveObjectRange").mockImplementation(async (_pid, id) => {
      if (id === 10) return { object_id: 10, start_frame: 2, end_frame: 8, is_active: true };
      return { object_id: 11, start_frame: 10, end_frame: 20, is_active: true };
    });
    vi.spyOn(bulkSelectionLib, "getBulkTrajectoryRejectionReason").mockResolvedValue(null);

    const store = useBulkLinkStore.getState();
    store.start(5, "link");
    store.armCapture({ left: 0, right: 100, top: 0, bottom: 100 });
    store.beginCapture(0);
    store.updateCaptureFrame(25);

    await store.select(5, 10, 5, "rectangle");
    await store.select(5, 11, 15, "rectangle");
    expect(useBulkLinkStore.getState().objects.map((o) => o.object_id)).toEqual([10, 11]);

    // Queue candidates (dedupes already selected objects)
    store.queueCandidates([
      { object_id: 10, start_frame: 2, end_frame: 8 },
      { object_id: 12, start_frame: 21, end_frame: 24 },
    ]);
    expect(useBulkLinkStore.getState().queuedCandidates.map((o) => o.object_id)).toEqual([12]);

    // Remove object 11 -> moves to excluded + rejected with manual reason
    store.remove(11);
    expect(useBulkLinkStore.getState().objects.map((o) => o.object_id)).toEqual([10]);
    expect(useBulkLinkStore.getState().rejected).toContain(11);

    // Re-add rejected object 11 back to selected
    store.addRejectedToSelected(11);
    expect(useBulkLinkStore.getState().objects.map((o) => o.object_id)).toEqual([10, 11]);
    expect(useBulkLinkStore.getState().rejected).not.toContain(11);

    // Shrinking capture window in link mode prunes object 11 (end_frame 20 > 12)
    store.updateCaptureFrame(12);
    expect(useBulkLinkStore.getState().objects.map((o) => o.object_id)).toEqual([10]);

    // Finish capture in delete mode prunes trajectories outside final range
    store.reset();
    store.start(5, "delete");
    store.armCapture();
    store.beginCapture(0);
    useBulkLinkStore.setState({
      objects: [
        { object_id: 10, start_frame: 2, end_frame: 8 },
        { object_id: 11, start_frame: 10, end_frame: 20 },
      ],
    });
    store.finishCapture(15);
    expect(useBulkLinkStore.getState().capturePhase).toBe("ready");
    expect(useBulkLinkStore.getState().objects.map((o) => o.object_id)).toEqual([10]);
  });
});
