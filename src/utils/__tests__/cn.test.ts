import { describe, expect, it } from "vitest";
import { cn } from "@/utils/cn";

describe("cn utility", () => {
  it("merges conditional classes and resolves Tailwind conflicts", () => {
    expect(cn("px-2 py-1", false && "hidden", "px-4")).toBe("py-1 px-4");
  });
});
