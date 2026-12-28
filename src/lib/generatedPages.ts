export type GeneratedPage = {
  url: string;
  title: string;
};

export const GENERATED_PAGES_STORAGE_KEY = "apt-generated-pages";
export const GENERATED_PAGES_UPDATED_EVENT = "apt-generated-pages-updated";

export function readGeneratedPages(): GeneratedPage[] {
  if (typeof window === "undefined") return [];
  try {
    const value = JSON.parse(window.localStorage.getItem(GENERATED_PAGES_STORAGE_KEY) || "[]");
    if (!Array.isArray(value)) return [];

    const pages = value.filter((page) => (
      typeof page?.url === "string" &&
      typeof page?.title === "string"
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

export function removeGeneratedPage(url: string) {
  if (typeof window === "undefined") return;
  const pages = readGeneratedPages().filter((page) => page.url !== url);
  window.localStorage.setItem(GENERATED_PAGES_STORAGE_KEY, JSON.stringify(pages));
  window.dispatchEvent(new Event(GENERATED_PAGES_UPDATED_EVENT));
}
