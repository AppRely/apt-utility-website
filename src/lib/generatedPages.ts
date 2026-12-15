export type GeneratedPage = {
  url: string;
  title: string;
};

export const GENERATED_PAGES_STORAGE_KEY = "apt-generated-pages";
export const GENERATED_PAGES_UPDATED_EVENT = "apt-generated-pages-updated";

// Remove registrations for generated pages that were deleted from the app.
const REMOVED_GENERATED_PAGE_PATHS = [
  "/ai_generated_largest_frame_gaps",
  "/ai_generated_next_linking_object",
  "/ai_generated_clip_suggestions",
  "/ai_generated_smallest_frame_gaps",
];

export function readGeneratedPages(): GeneratedPage[] {
  if (typeof window === "undefined") return [];
  try {
    const value = JSON.parse(window.localStorage.getItem(GENERATED_PAGES_STORAGE_KEY) || "[]");
    if (!Array.isArray(value)) return [];

    const pages = value.filter((page) => (
      typeof page?.url === "string" &&
      typeof page?.title === "string" &&
      !REMOVED_GENERATED_PAGE_PATHS.some((path) => {
        try {
          return new URL(page.url, window.location.origin).pathname === path;
        } catch {
          return false;
        }
      })
    ));

    if (pages.length !== value.length) {
      window.localStorage.setItem(GENERATED_PAGES_STORAGE_KEY, JSON.stringify(pages));
    }
    return pages;
  } catch {
    return [];
  }
}

export function registerGeneratedPage(page: GeneratedPage) {
  if (typeof window === "undefined") return;
  const pages = readGeneratedPages();
  const next = [page, ...pages.filter((existing) => existing.url !== page.url)];
  window.localStorage.setItem(GENERATED_PAGES_STORAGE_KEY, JSON.stringify(next));
  window.dispatchEvent(new Event(GENERATED_PAGES_UPDATED_EVENT));
}
