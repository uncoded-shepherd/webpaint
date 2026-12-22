/**
 * The only way a file leaves the app: a browser download. Nothing is uploaded
 * and nothing is written to the disk by the page itself.
 */
export function download(blob: Blob, fileName: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  const url = link.href;
  link.download = fileName;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // Not at once: Safari reads the blob after the click has returned.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

// \p{Cc} is every control character.
const FORBIDDEN = /[\p{Cc}\\/:*?"<>|]+/gu;

/** A name that every system accepts as a file name. */
export function safeFileName(name: string): string {
  const cleaned = name
    .replace(FORBIDDEN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|[. ]+$/g, '');
  return cleaned.slice(0, 120) || 'Untitled';
}
