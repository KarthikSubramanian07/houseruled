// localStorage that never throws. Storage can be blocked or full (locked-down
// Safari, private embeds, quota); values that can't be saved are kept in memory
// so they stay the same until the page is closed.

const unsaved = new Map<string, string>();

export function readStored(key: string): string | null {
  const kept = unsaved.get(key);
  if (kept !== undefined) return kept;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, value);
  }
}
