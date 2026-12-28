// lib/api/getUniqueIdsData.ts
const API_BASE = process.env.NEXT_PUBLIC_SERVER_ENDPOINT;

export interface UniqueIdObject {
  id: number;
  start_frame: number;
  end_frame: number;
  N_frame: number;
  trk_len: number;
  start_coordinate: [number, number];
  end_coordinate: [number, number];
}

export interface UniqueIdsResponse {
  status: "success" | "error";
  data: {
    project_id: number | string; // backend may return string
    objects: UniqueIdObject[];
  };
}

export const getUniqueIdsData = async (
  projectId: number,
  startFrame: number,
  endFrame: number,
  signal?: AbortSignal
): Promise<UniqueIdsResponse | null> => {
  if (!Number.isInteger(startFrame) || !Number.isInteger(endFrame) || startFrame < 0 || endFrame < startFrame) {
    throw new Error("Invalid unique IDs frame range");
  }
  // Skip oversized requests entirely; callers should request a local window.
  if (endFrame - startFrame + 1 > 251 || signal?.aborted) return null;
  return fetchUniqueIdsRange(projectId, startFrame, endFrame, signal);
};

/** Fetch project-wide lifecycle bounds for the boundary-marker timeline. */
export const getAllUniqueIdsData = async (
  projectId: number,
  signal?: AbortSignal,
): Promise<UniqueIdsResponse> => {
  const response = await fetch(`${API_BASE}/api/v1/videos/${projectId}/unique-ids/`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.status !== "success" || !data?.data?.objects) {
    throw new Error(data?.message || `Failed to fetch project object ranges (HTTP ${response.status})`);
  }
  return {
    ...data,
    data: {
      ...data.data,
      objects: data.data.objects.map((object: UniqueIdObject & { object_id?: number }) => ({
        ...object,
        id: object.object_id ?? object.id,
      })),
    },
  } as UniqueIdsResponse;
};

const fetchUniqueIdsRange = async (
  projectId: number,
  startFrame: number,
  endFrame: number,
  signal?: AbortSignal
): Promise<UniqueIdsResponse | null> => {
  const url = `${API_BASE}/api/v1/videos/${projectId}/unique-ids/?start_frame=${startFrame}&end_frame=${endFrame}`;

  try {
    const response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      signal,
    });

    if (response.status === 429) {
      // Rate limiting is a recoverable state during playback. Let callers
      // retain their current data and retry on their normal schedule instead
      // of surfacing an application-level error overlay.
      console.warn("Unique IDs request was rate limited; keeping current data.");
      return null;
    }

    if (!response.ok) {
      const details = await response.json().catch(() => null);
      throw new Error(`Failed to fetch unique IDs (HTTP ${response.status}): ${
        details?.errors ? JSON.stringify(details.errors) : details?.message || response.statusText
      }`);
    }

    const data = await response.json();

    // Optional: validate shape
    if (data?.status !== "success" || !data?.data?.objects) {
      throw new Error("Invalid response structure");
    }

    return {
      ...data,
      data: {
        ...data.data,
        objects: data.data.objects.map((object: UniqueIdObject & { object_id?: number }) => ({
          ...object,
          id: object.object_id ?? object.id,
        })),
      },
    } as UniqueIdsResponse;
  } catch (err: any) {
    if (err?.name === "AbortError") {
      console.log("Unique IDs request cancelled");
      return null;
    }
    console.error("[Unique IDs API Error]", err);
    throw err;
  }
};
