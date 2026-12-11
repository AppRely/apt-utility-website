import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import ConfusionTable from "@/components/dashboard/ConfusionTable";

const sampleRows = [
  {
    frame_no: 10,
    current_object_id: 2,
    nearby_object_count: 3,
    nearby_object_ids: [4, 5, 6],
    confusion_score: 0.85,
  },
  {
    frame_no: 5,
    current_object_id: 1,
    nearby_object_count: 2,
    nearby_object_ids: [7, 8],
    confusion_score: 0.45,
  },
];

describe("ConfusionTable", () => {
  it("renders loading and empty states", () => {
    const { rerender } = render(
      <ConfusionTable rows={[]} loading={true} onRowClick={vi.fn()} />,
    );
    expect(screen.getByText("Loading...")).toBeInTheDocument();

    rerender(
      <ConfusionTable
        rows={[]}
        loading={false}
        message="Nothing here"
        onRowClick={vi.fn()}
      />,
    );
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
  });

  it("renders rows, supports sorting/filtering, and calls onRowClick", () => {
    const onRowClick = vi.fn();
    render(
      <ConfusionTable rows={sampleRows} loading={false} onRowClick={onRowClick} />,
    );

    expect(screen.getByText("4, 5, 6")).toBeInTheDocument();
    expect(screen.getByText("7, 8")).toBeInTheDocument();

    // Sort by Frame ascending -> frame 5 should come before frame 10
    fireEvent.click(screen.getByRole("button", { name: /Frame/i }));
    const bodyRows = screen.getAllByRole("row").slice(2); // skip header + filter rows
    expect(bodyRows[0]).toHaveTextContent("5");

    // Filter by Nearby IDs = "7"
    const nearbyFilter = screen.getByLabelText("Filter Nearby IDs");
    fireEvent.change(nearbyFilter, { target: { value: "7" } });
    expect(screen.queryByText("4, 5, 6")).not.toBeInTheDocument();
    expect(screen.getByText("7, 8")).toBeInTheDocument();

    fireEvent.click(screen.getByText("7, 8"));
    expect(onRowClick).toHaveBeenCalledWith(5, 1);
  });
});
