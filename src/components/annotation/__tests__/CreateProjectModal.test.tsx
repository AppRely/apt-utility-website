import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import CreateProjectModal from "@/components/annotation/CreateProjectModal";

describe("CreateProjectModal", () => {
  it("shows validation error when submitted with short project name and no file", async () => {
    const user = userEvent.setup();
    const client = new QueryClient();

    render(
      <QueryClientProvider client={client}>
        <CreateProjectModal open={true} onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    const nameInput = screen.getByRole("textbox");
    await user.type(nameInput, "ab");
    await user.click(screen.getByRole("button", { name: /create/i }));

    expect(screen.getByText("Project name must be at least 3 characters")).toBeInTheDocument();
  });
});
