export type ThemePreference = "system" | "light" | "dark";

const storageKey = "notion-lite-theme";
const subscribers = new Set<() => void>();
let preference: ThemePreference = "system";
let media: MediaQueryList | undefined;
let theme: "light" | "dark" = "light";

function applyTheme() {
  theme = preference === "system" ? (media?.matches ? "dark" : "light") : preference;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#090A0E" : "#F6F7FB");
  for (const subscribe of subscribers) subscribe();
}

export function initTheme() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "system" || saved === "light" || saved === "dark") preference = saved;
  } catch {
    // The in-memory preference is still usable.
  }
  media?.removeEventListener("change", applyTheme);
  media = window.matchMedia?.("(prefers-color-scheme: dark)");
  media?.addEventListener("change", applyTheme);
  applyTheme();
}

export function setThemePreference(value: ThemePreference) {
  preference = value;
  try {
    localStorage.setItem(storageKey, value);
  } catch {
    // The in-memory preference is still usable.
  }
  applyTheme();
}

export const getThemePreference = () => preference;
export const getResolvedTheme = () => theme;
export function subscribeToTheme(subscriber: () => void) {
  subscribers.add(subscriber);
  return () => { subscribers.delete(subscriber); };
}
