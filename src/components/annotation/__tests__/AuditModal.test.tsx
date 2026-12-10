import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import AuditModal from "@/components/annotation/AuditModal";
import * as getActivityLogsApi from "@/lib/api/getActivityLogs";
import * as exportLogsApi from "@/lib/api/exportActivityLogs";

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("AuditModal", () => {
  it("shows loading state then empty state when logs are empty", async () => {
    vi.spyOn(getActivityLogsApi, "getActivityLogs").mockResolvedValue({
      status: "success",
      data: { logs: [] },
    });

    renderWithQuery(<AuditModal open={true} onClose={vi.fn()} projectId={1} />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("No activity logs found")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Export CSV/i })).toBeDisabled();
  });

  it("renders error message on failure", async () => {
    vi.spyOn(getActivityLogsApi, "getActivityLogs").mockRejectedValue(new Error("boom"));

    renderWithQuery(<AuditModal open={true} onClose={vi.fn()} projectId={1} />);
    await waitFor(() => {
      expect(screen.getByText("Failed to load logs")).toBeInTheDocument();
    });
  });

  it("renders interpolate_all with >10 trajectories collapsible toggle and triggers CSV export", async () => {
    const user = userEvent.setup();
    const manyObjects = Array.from({ length: 12 }, (_, idx) => ({
      object_id: idx + 1,
      start_frame: 0,
      end_frame: 10,
      gaps_filled: 1,
      frames_created: 2,
    }));

    vi.spyOn(getActivityLogsApi, "getActivityLogs").mockResolvedValue({
      status: "success",
      data: {
        logs: [
          {
            activity_id: 101,
            operation: "interpolate_all",
            activity_updated_at: "2026-12-08T10:00:00Z",
            objects_data: {
              mode: "all_trajectories",
              objects: manyObjects,
              total_trajectories_modified: 12,
              total_gaps_filled: 12,
              total_frames_created: 24,
            },
          },
        ],
      },
    });
    const exportSpy = vi.spyOn(exportLogsApi, "exportActivityLogs").mockResolvedValue();

    renderWithQuery(<AuditModal open={true} onClose={vi.fn()} projectId={5} />);

    await waitFor(() => {
      expect(screen.getByText(/Show all 12 modified trajectories \(\+2 more\)/i)).toBeInTheDocument();
    });
    expect(screen.getAllByText(/Fill all gaps \(1 gap, 2 frames\)/)).toHaveLength(10);

    await user.click(screen.getByRole("button", { name: /Show all 12 modified trajectories/i }));
    expect(screen.getAllByText(/Fill all gaps \(1 gap, 2 frames\)/)).toHaveLength(12);

    await user.click(screen.getByRole("button", { name: /Export CSV/i }));
    expect(exportSpy).toHaveBeenCalledWith(5);
  });
});
