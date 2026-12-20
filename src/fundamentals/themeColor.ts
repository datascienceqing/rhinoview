/** Canvas drawing cannot resolve `var(--up)`, so read the theme's value, with the stock fallback. */
export function themeColor(name: string, fallback: string): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v === '' ? fallback : v;
  } catch {
    return fallback;
  }
}
