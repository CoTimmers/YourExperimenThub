// Magic-byte sniffing for the upload allowlist. Extension and declared MIME
// are attacker-controlled; the first bytes of the file are checked too. The
// container family alone is not enough: HEIC, 3GP and QuickTime files also
// start with an ISO-BMFF `ftyp` box and every Matroska file starts with the
// EBML magic, but browsers only play MP4 and WebM — so the `ftyp` brands and
// the EBML DocType are inspected as well.

export type VideoKind = 'mp4' | 'webm';

/** Bytes the sniffer wants to look at (ftyp box / EBML header prefix). */
export const MAGIC_HEAD_BYTES = 256;

// ISO-BMFF brands browsers decode as MP4 video (major or compatible brand).
const MP4_BRANDS = new Set([
  'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9',
  'mp41', 'mp42', 'mp71', 'avc1', 'av01', 'dash', 'M4V ', 'M4VP', 'M4VH', 'MSNV', 'NDSC', 'XAVC',
]);

function sniffIsoBmff(head: Buffer): VideoKind | null {
  if (head.length < 12 || head.subarray(4, 8).toString('latin1') !== 'ftyp') return null;
  const boxSize = head.readUInt32BE(0);
  // ftyp: size(4) type(4) major_brand(4) minor_version(4) compatible_brands(4*n).
  const end = Math.min(head.length, boxSize >= 16 ? boxSize : head.length);
  const brands = [head.subarray(8, 12).toString('latin1')];
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    brands.push(head.subarray(offset, offset + 4).toString('latin1'));
  }
  return brands.some((brand) => MP4_BRANDS.has(brand)) ? 'mp4' : null;
}

// EBML variable-size integers: the number of leading zero bits gives the
// length; element IDs keep their marker bit, sizes drop it.
function readVint(buf: Buffer, offset: number, keepMarker: boolean): { value: number; length: number } | null {
  const first = buf[offset];
  if (first === undefined || first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while ((first & mask) === 0) {
    length += 1;
    mask >>= 1;
  }
  if (length > 8 || offset + length > buf.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  for (let i = 1; i < length; i += 1) value = value * 256 + buf[offset + i]!;
  return { value, length };
}

const EBML_DOCTYPE_ID = 0x4282;

function sniffEbml(head: Buffer): VideoKind | null {
  if (head.length < 4 || head[0] !== 0x1a || head[1] !== 0x45 || head[2] !== 0xdf || head[3] !== 0xa3) return null;
  const headerSize = readVint(head, 4, false);
  if (!headerSize) return null;
  let offset = 4 + headerSize.length;
  const end = Math.min(head.length, offset + headerSize.value);
  while (offset < end) {
    const id = readVint(head, offset, true);
    if (!id) return null;
    const size = readVint(head, offset + id.length, false);
    if (!size) return null;
    const dataStart = offset + id.length + size.length;
    if (id.value === EBML_DOCTYPE_ID) {
      const docType = head.subarray(dataStart, Math.min(end, dataStart + size.value)).toString('latin1');
      return docType.replace(/\0+$/, '') === 'webm' ? 'webm' : null;
    }
    offset = dataStart + size.value;
  }
  return null;
}

export function sniffVideoKind(head: Buffer): VideoKind | null {
  return sniffIsoBmff(head) ?? sniffEbml(head);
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
