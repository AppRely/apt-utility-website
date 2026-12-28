import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "@/components/annotation/ConfirmDialog";

describe("ConfirmDialog", () => {
  it("renders title, description, and calls onConfirm / onOpenChange", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <ConfirmDialog
        open={true}
        onOpenChange={onOpenChange}
        title="Delete Trajectory"
        description={<span>Are you sure?</span>}
        confirmText="Delete"
        loading={false}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByText("Delete Trajectory")).toBeInTheDocument();
    expect(screen.getByText("Are you sure?")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("disables confirm button and displays loadingText when loading", () => {
    render(
      <ConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        title="Confirm"
        description="Wait"
        confirmText="Save"
        loading={true}
        loadingText="Saving..."
        onConfirm={vi.fn()}
      />,
    );

    const btn = screen.getByRole("button", { name: "Saving..." });
    expect(btn).toBeDisabled();
  });
});
