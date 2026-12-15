import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import AnnotationLandingPage from "@/components/annotation/AnnotationLandingPage";
import * as projectListApi from "@/lib/api/getProjectList";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

describe("AnnotationLandingPage", () => {
  it("renders fetched projects and filters by search query", async () => {
    const user = userEvent.setup();
    vi.spyOn(projectListApi, "getProjectList").mockResolvedValue({
      status: "success",
      data: [
        {
          project_id: 1,
          project_name: "Mouse Trial Alpha",
          video_name: "alpha.mp4",
          trk_file_name: "alpha.trk",
          status: "Completed",
          created_at: "2026-12-08T08:00:00Z",
          fps: 30,
          width: 640,
          height: 480,
          duration: 10,
          skeleton_graph: [],
        },
        {
          project_id: 2,
          project_name: "Fly Arena Beta",
          video_name: "beta.mp4",
          trk_file_name: "beta.trk",
          status: "Completed",
          created_at: "2026-12-08T09:00:00Z",
          fps: 30,
          width: 640,
          height: 480,
          duration: 10,
          skeleton_graph: [],
        },
      ],
      pagination: { total_pages: 1, total_items: 2 },
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <AnnotationLandingPage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Mouse Trial Alpha")).toBeInTheDocument();
      expect(screen.getByText("Fly Arena Beta")).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/search/i);
    await user.type(searchInput, "Fly");

    expect(screen.queryByText("Mouse Trial Alpha")).not.toBeInTheDocument();
    expect(screen.getByText("Fly Arena Beta")).toBeInTheDocument();
  });
});
