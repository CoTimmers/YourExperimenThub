import { describe, expect, it } from 'vitest';
import { MAGIC_HEAD_BYTES, sniffVideoKind } from '../src/lib/magic.js';
import {
  ebmlBytes,
  ftypBytes,
  heicBytes,
  matroskaBytes,
  mp4Bytes,
  quickTimeBytes,
  threeGpBytes,
  webmBytes,
} from './helpers/media.js';

const head = (bytes: Buffer) => bytes.subarray(0, MAGIC_HEAD_BYTES);

describe('sniffVideoKind', () => {
  it('accepts ISO-BMFF files carrying an MP4 brand', () => {
    expect(sniffVideoKind(head(mp4Bytes()))).toBe('mp4');
    expect(sniffVideoKind(head(ftypBytes('mp42', ['mp42', 'isom'])))).toBe('mp4');
    expect(sniffVideoKind(head(ftypBytes('M4V ', ['M4V ', 'mp42', 'isom'])))).toBe('mp4');
    // Only a compatible brand is MP4: still playable by browsers.
    expect(sniffVideoKind(head(ftypBytes('qt  ', ['qt  ', 'isom'])))).toBe('mp4');
  });

  it('rejects ISO-BMFF files that are not MP4 video', () => {
    expect(sniffVideoKind(head(heicBytes()))).toBeNull();
    expect(sniffVideoKind(head(quickTimeBytes()))).toBeNull();
    expect(sniffVideoKind(head(threeGpBytes()))).toBeNull();
  });

  it('accepts EBML files whose DocType is webm and rejects other Matroska', () => {
    expect(sniffVideoKind(head(webmBytes()))).toBe('webm');
    expect(sniffVideoKind(head(matroskaBytes()))).toBeNull();
    expect(sniffVideoKind(head(ebmlBytes('webmx')))).toBeNull();
  });

  it('rejects garbage and truncated heads', () => {
    expect(sniffVideoKind(Buffer.alloc(0))).toBeNull();
    expect(sniffVideoKind(Buffer.from('not a video at all, just text'))).toBeNull();
    expect(sniffVideoKind(mp4Bytes().subarray(0, 10))).toBeNull();
    expect(sniffVideoKind(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))).toBeNull();
    expect(sniffVideoKind(webmBytes().subarray(0, 12))).toBeNull();
  });
});
