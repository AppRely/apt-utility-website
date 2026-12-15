import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BulkLinkPanel } from "@/components/dashboard/BulkLinkPanel";
import { useBulkLinkStore } from "@/store/bulkLinkStore";

describe("BulkLinkPanel", () => {
  beforeEach(() => {
    useBulkLinkStore.getState().reset();
  });

  it("renders selected, candidate, and rejected trajectories and supports removal", async () => {
    const user = userEvent.setup();
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <BulkLinkPanel
          projectId={1}
          videoColorTheme="light"
          onSuccess={vi.fn()}
          onDeleteSuccess={vi.fn()}
        />
      </QueryClientProvider>,
    );

    // BulkLinkPanel resets the store on mount, so populate state after render.
    act(() => {
      useBulkLinkStore.setState({
        projectId: 1,
        active: true,
        mode: "link",
        capturePhase: "ready",
        captureStart: 0,
        captureEnd: 20,
        objects: [
          { object_id: 1, start_frame: 0, end_frame: 8 },
          { object_id: 2, start_frame: 10, end_frame: 18 },
        ],
        candidates: [{ object_id: 3, start_frame: 19, end_frame: 20 }],
        rejected: [4],
        rejectedReasons: { 4: "Trajectory leaves the selection rectangle." },
        resolvedRanges: { 4: { object_id: 4, start_frame: 5, end_frame: 9 } },
      });
    });

    expect(screen.getByLabelText("Selected trajectories")).toBeInTheDocument();
    expect(screen.getByLabelText("Rejected trajectories")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove object 2" }));
    expect(useBulkLinkStore.getState().objects.map((o) => o.object_id)).toEqual([1]);
  });
});
