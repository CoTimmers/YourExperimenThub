// Magic-byte sniffing for the upload allowlist. Extension and declared MIME
// are attacker-controlled; the first bytes of the file are checked too.

export type VideoKind = 'mp4' | 'webm';

export function sniffVideoKind(head: Buffer): VideoKind | null {
  if (head.length >= 12) {
    // MP4/QuickTime family: [4-byte size]"ftyp" at offset 4.
    if (head.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4';
  }
  if (head.length >= 4) {
    // WebM/Matroska: EBML header 1A 45 DF A3.
    if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm';
  }
  return null;
}

export const VIDEO_MIME: Record<VideoKind, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
};

export const ALLOWED_EXTENSIONS: Record<string, VideoKind> = {
  '.mp4': 'mp4',
  '.m4v': 'mp4',
  '.webm': 'webm',
};
