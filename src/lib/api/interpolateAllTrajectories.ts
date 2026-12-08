const API_BASE = process.env.NEXT_PUBLIC_SERVER_ENDPOINT;

export type SkippedTrajectoryGap = {
  object_id: number;
  start_frame: number;
  end_frame: number;
  reason: string;
};

export type InterpolateAllTrajectoriesResult = {
  total_trajectories_found: number;
  total_trajectories_processed: number;
  total_trajectories_modified: number;
  total_gaps_filled: number;
  total_frames_created: number;
  skipped: SkippedTrajectoryGap[];
  success: boolean;
};

export type InterpolateAllTrajectoriesResponse = {
  status: string;
  data: InterpolateAllTrajectoriesResult;
  message?: string;
};

export const interpolateAllTrajectories = async (
  projectId: number,
  payload?: { object_ids?: number[] },
): Promise<InterpolateAllTrajectoriesResponse> => {
  const res = await fetch(
    `${API_BASE}/api/v1/videos/${projectId}/interpolate-all-trajectories/`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload ?? {}),
    },
  );

  const result = await res.json().catch(() => null);
  if (!res.ok || result?.status !== "success" || result?.data?.success !== true) {
    throw new Error(result?.message || "Failed to interpolate all trajectories");
  }

  return result;
};
