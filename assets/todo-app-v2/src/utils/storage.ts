/**
 * Typed localStorage helpers with error handling.
 * Falls back gracefully when localStorage is unavailable (e.g. private browsing, SSR).
 */

export function getItem<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function setItem<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Silently fail — storage may be full or disabled
  }
}
