import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { reducer, toast, useToast } from "@/components/hooks/use-toast";

describe("use-toast", () => {
  it("handles ADD_TOAST, UPDATE_TOAST, DISMISS_TOAST, and REMOVE_TOAST in reducer", () => {
    const added = reducer(
      { toasts: [] },
      { type: "ADD_TOAST", toast: { id: "1", title: "Saved", open: true } },
    );
    expect(added.toasts).toHaveLength(1);

    const updated = reducer(added, {
      type: "UPDATE_TOAST",
      toast: { id: "1", title: "Updated" },
    });
    expect(updated.toasts[0].title).toBe("Updated");

    const dismissed = reducer(updated, { type: "DISMISS_TOAST", toastId: "1" });
    expect(dismissed.toasts[0].open).toBe(false);

    const removed = reducer(dismissed, { type: "REMOVE_TOAST", toastId: "1" });
    expect(removed.toasts).toHaveLength(0);

    const cleared = reducer(added, { type: "REMOVE_TOAST" });
    expect(cleared.toasts).toHaveLength(0);
  });

  it("publishes and updates toasts through toast() and useToast()", () => {
    const { result } = renderHook(() => useToast());

    let handle!: ReturnType<typeof toast>;
    act(() => {
      handle = toast({ title: "Hello" });
    });
    expect(result.current.toasts[0].title).toBe("Hello");

    act(() => {
      handle.update({ id: handle.id, title: "Done" });
    });
    expect(result.current.toasts[0].title).toBe("Done");

    act(() => {
      handle.dismiss();
    });
    expect(result.current.toasts[0].open).toBe(false);
  });
});
