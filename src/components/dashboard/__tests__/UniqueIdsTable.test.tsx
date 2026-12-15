import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import UniqueIdsTable from "@/components/dashboard/UniqueIdsTable";

const sampleData = {
  objects: [
    {
      object_id: 1,
      N_frame: 10,
      trk_len: 10,
      start_frame: 0,
      end_frame: 9,
      best_match: 2,
      best_match_score: 0.9123,
      best_match_uncertainty: 0.05,
      second_match: 3,
      second_match_score: 0.4,
      other_matches: [{ object_id: 4, match_score: 0.2, rank: 3 }],
    },
    {
      object_id: 2,
      N_frame: 5,
      trk_len: 5,
      start_frame: 12,
      end_frame: 16,
      best_match: null,
      best_match_score: null,
      best_match_uncertainty: null,
      second_match: null,
      second_match_score: null,
      other_matches: [],
    },
  ],
};

describe("UniqueIdsTable", () => {
  it("renders loading and empty states", () => {
    const { rerender } = render(
      <UniqueIdsTable
        data={null}
        isLoading={true}
        selectedIds={[]}
        linkedIds={[]}
        highlightedId={null}
        onSelectRow={vi.fn()}
      />,
    );
    expect(screen.getByText("Loading...")).toBeInTheDocument();

    rerender(
      <UniqueIdsTable
        data={{ objects: [] }}
        isLoading={false}
        selectedIds={[]}
        linkedIds={[]}
        highlightedId={null}
        onSelectRow={vi.fn()}
      />,
    );
    expect(screen.getByText("No matching rows")).toBeInTheDocument();
  });

  it("renders trajectory rows, sorts, filters, and handles row selection", () => {
    const onSelectRow = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();

    render(
      <UniqueIdsTable
        data={sampleData}
        isLoading={false}
        selectedIds={[1]}
        linkedIds={[2]}
        highlightedId={1}
        onSelectRow={onSelectRow}
      />,
    );

    expect(screen.getByText("0.9123")).toBeInTheDocument();

    // Sort by Start frame descending -> object 2 (start 12) first
    fireEvent.click(screen.getByRole("button", { name: /^Start$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Start$/i }));
    const rows = screen.getAllByRole("row").slice(2);
    expect(rows[0]).toHaveTextContent("12");

    // Filter by ID = "1"
    const idFilter = screen.getByLabelText("Filter ID");
    fireEvent.change(idFilter, { target: { value: "1" } });
    expect(screen.getByText("0.9123")).toBeInTheDocument();
    expect(screen.queryByText("12")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("0.9123"));
    expect(onSelectRow).toHaveBeenCalledWith(1);
  });
});
