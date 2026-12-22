/** What the first bytes say a file is. The name and the MIME type are only hints. */
export type SourceKind =
  'png' | 'jpeg' | 'gif' | 'webp' | 'avif' | 'heic' | 'bmp' | 'tiff' | 'ico' | 'pdf' | 'zip';

const HEIC_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'];

export function sniff(bytes: Uint8Array): SourceKind | null {
  const text = (from: number, to: number): string =>
    String.fromCharCode(...bytes.subarray(from, to));
  const starts = (...head: number[]): boolean => head.every((byte, i) => bytes[i] === byte);

  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpeg';
  if (text(0, 4) === 'GIF8') return 'gif';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  if (starts(0x49, 0x49, 42, 0) || starts(0x49, 0x49, 43, 0)) return 'tiff';
  if (starts(0x4d, 0x4d, 0, 42) || starts(0x4d, 0x4d, 0, 43)) return 'tiff';
  if (starts(0x50, 0x4b, 3, 4) || starts(0x50, 0x4b, 5, 6)) return 'zip';
  if (starts(0, 0, 1, 0) && (bytes[4] ?? 0) + (bytes[5] ?? 0) > 0) return 'ico';
  if (text(4, 8) === 'ftyp') {
    // The main brand, then the ones the file says it also fits.
    const length = Math.min((bytes[2]! << 8) | bytes[3]!, 256);
    const brands = [text(8, 12)];
    for (let at = 16; at + 4 <= length; at += 4) brands.push(text(at, at + 4));
    if (brands.some((brand) => brand === 'avif' || brand === 'avis')) return 'avif';
    if (brands.some((brand) => HEIC_BRANDS.includes(brand))) return 'heic';
    return null;
  }
  // Last, because two letters are easy to match by accident.
  if (text(0, 2) === 'BM' && bytes.length >= 26) return 'bmp';
  // A PDF may have a little junk in front of its header.
  if (text(0, 1024).includes('%PDF-')) return 'pdf';
  return null;
}
