let clearTimer: number | undefined;

export async function writeEphemeralClipboard(value: string, ttlMs = 30_000): Promise<void> {
  await navigator.clipboard.writeText(value);
  if (clearTimer) window.clearTimeout(clearTimer);
  clearTimer = window.setTimeout(async () => {
    try {
      const current = await navigator.clipboard.readText();
      if (current === value) await navigator.clipboard.writeText('');
    } catch {
      // Clipboard permissions may not allow reading.
    }
  }, ttlMs);
}

export async function clearEphemeralClipboard(): Promise<void> {
  if (clearTimer) window.clearTimeout(clearTimer);
  clearTimer = undefined;
  try { await navigator.clipboard.writeText(''); } catch { /* permission denied */ }
}
