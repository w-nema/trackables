/**
 * Showcase-only `localStorage` mirror so visitors can inspect captured events across
 * full-page navigations (e.g., `index.html` <-> `concepts.html`) and clear them manually.
 *
 * Note: `trackables` Core (`src/trackables.js`) never touches `localStorage`.
 */

export const MIRROR_STORAGE_KEY = "trackables.showcase.events";
export const MAX_MIRRORED_EVENTS = 200;

export function readMirroredEvents() {
  try {
    const raw = window.localStorage.getItem(MIRROR_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendMirroredEvent(event, valid) {
  const existing = readMirroredEvents();
  if (event?.id && existing.some((entry) => entry?.event?.id === event.id)) {
    return existing;
  }
  const next = [{ event, valid }, ...existing].slice(0, MAX_MIRRORED_EVENTS);
  try {
    window.localStorage.setItem(MIRROR_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota or private-mode storage errors
  }
  return next;
}

export function clearMirroredEvents() {
  try {
    window.localStorage.removeItem(MIRROR_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  return [];
}
