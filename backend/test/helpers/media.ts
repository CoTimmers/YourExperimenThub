import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

// Tiny synthetic media fixtures: enough container structure for the magic-byte
// sniffer, never decodable (ffmpeg is not required by these suites).

/** ISO-BMFF file: an `ftyp` box with the given brands followed by an `mdat` box. */
export function ftypBytes(major: string, compatible: string[], totalSize = 4096): Buffer {
  const ftyp = Buffer.alloc(16 + 4 * compatible.length);
  ftyp.writeUInt32BE(ftyp.length, 0);
  ftyp.write('ftyp', 4, 'latin1');
  ftyp.write(major.padEnd(4, ' ').slice(0, 4), 8, 'latin1');
  ftyp.writeUInt32BE(0x200, 12);
  compatible.forEach((brand, i) => ftyp.write(brand.padEnd(4, ' ').slice(0, 4), 16 + 4 * i, 'latin1'));
  const mdat = Buffer.alloc(Math.max(8, totalSize - ftyp.length), 0x42);
  mdat.writeUInt32BE(mdat.length, 0);
  mdat.write('mdat', 4, 'latin1');
  return Buffer.concat([ftyp, mdat]);
}

export const mp4Bytes = (totalSize?: number) => ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], totalSize);
export const heicBytes = (totalSize?: number) => ftypBytes('heic', ['mif1', 'heic'], totalSize);
export const quickTimeBytes = (totalSize?: number) => ftypBytes('qt  ', ['qt  '], totalSize);
export const threeGpBytes = (totalSize?: number) => ftypBytes('3gp4', ['3gp4', '3gp5'], totalSize);

function ebmlElement(id: number[], data: Buffer | number[]): Buffer {
  const payload = Buffer.from(data);
  return Buffer.concat([Buffer.from(id), Buffer.from([0x80 | payload.length]), payload]);
}

/** EBML file: a complete EBML header with the given DocType, then padding. */
export function ebmlBytes(docType: string, totalSize = 4096): Buffer {
  const children = Buffer.concat([
    ebmlElement([0x42, 0x86], [0x01]), // EBMLVersion
    ebmlElement([0x42, 0xf7], [0x01]), // EBMLReadVersion
    ebmlElement([0x42, 0xf2], [0x04]), // EBMLMaxIDLength
    ebmlElement([0x42, 0xf3], [0x08]), // EBMLMaxSizeLength
    ebmlElement([0x42, 0x82], Buffer.from(docType, 'latin1')), // DocType
    ebmlElement([0x42, 0x87], [0x02]), // DocTypeVersion
    ebmlElement([0x42, 0x85], [0x02]), // DocTypeReadVersion
  ]);
  const header = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | children.length]), children]);
  // Segment element with "unknown" size, then zero padding.
  const segment = Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  const padding = Buffer.alloc(Math.max(0, totalSize - header.length - segment.length));
  return Buffer.concat([header, segment, padding]);
}

export const webmBytes = (totalSize?: number) => ebmlBytes('webm', totalSize);
export const matroskaBytes = (totalSize?: number) => ebmlBytes('matroska', totalSize);

export type MultipartPart =
  | { name: string; value: string }
  | { name: string; filename: string; contentType: string; data: Buffer };

/** Encodes a multipart/form-data body for app.inject(). */
export function multipartBody(parts: MultipartPart[]) {
  const boundary = `----yeh-test-${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if ('filename' in part) {
      chunks.push(Buffer.from(
        `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n` +
        `Content-Type: ${part.contentType}\r\n\r\n`,
      ));
      chunks.push(part.data);
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value}`));
    }
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

export interface TestVideoOptions {
  ownerId: string;
  visibility?: 'public' | 'unlisted' | 'private';
  bytes?: Buffer;
  title?: string;
  description?: string;
  /** Comma-separated like the upload form ("art,music"), stored as text[]. */
  tags?: string;
  withThumb?: boolean;
  viewCount?: number;
  publishedAt?: Date;
}

/** Stores a fixture through the StorageAdapter and inserts its Video row. */
export async function createTestVideo(options: TestVideoOptions) {
  const { prisma } = await import('../../src/lib/prisma.js');
  const { storage } = await import('../../src/lib/storage.js');
  const id = randomUUID();
  const bytes = options.bytes ?? mp4Bytes(2048);
  const fileKey = `videos/${id}.mp4`;
  await storage.save(fileKey, Readable.from([bytes]));
  let thumbPath: string | null = null;
  if (options.withThumb) {
    thumbPath = `thumbs/${id}.jpg`;
    await storage.save(thumbPath, Readable.from([Buffer.from([0xff, 0xd8, 0xff, 0xd9])]));
  }
  // Accounted like an upload: the owner's storageUsedBytes covers every video.
  await prisma.user.update({
    where: { id: options.ownerId },
    data: { storageUsedBytes: { increment: bytes.length } },
  });
  const video = await prisma.video.create({
    data: {
      id,
      ownerId: options.ownerId,
      title: options.title ?? `Video ${id.slice(0, 8)}`,
      description: options.description ?? '',
      tags: (options.tags ?? '').split(',').filter((tag) => tag.length > 0),
      visibility: options.visibility ?? 'public',
      filePath: fileKey,
      thumbPath,
      mimeType: 'video/mp4',
      fileSize: bytes.length,
      durationSec: 0,
      viewCount: options.viewCount ?? 0,
      ...(options.publishedAt ? { publishedAt: options.publishedAt } : {}),
    },
  });
  return { id, fileKey, bytes, video };
}

export const cursorOf = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
