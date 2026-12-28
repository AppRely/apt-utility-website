import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BulkLinkOverlapDialog } from "@/components/dashboard/BulkLinkOverlapDialog";

describe("BulkLinkOverlapDialog", () => {
  it("parses structured trajectory conflict message and computes intersection range", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    render(
      <BulkLinkOverlapDialog
        open={true}
        message="Bulk link stopped: Trajectory #5 (10–25) overlaps with Trajectory #2 (15–30) and cannot be bulk linked."
        onOpenChange={onOpenChange}
      />,
    );

    expect(screen.getByText("Overlapping trajectories detected")).toBeInTheDocument();
    expect(screen.getByText("Trajectory #5")).toBeInTheDocument();
    expect(screen.getByText("Trajectory #2")).toBeInTheDocument();
    expect(screen.getByText(/15–25/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("renders raw message fallback when conflict string is unstructured", () => {
    render(
      <BulkLinkOverlapDialog
        open={true}
        message="Custom overlap error"
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Custom overlap error")).toBeInTheDocument();
  });
});
