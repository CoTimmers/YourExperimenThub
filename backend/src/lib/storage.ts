import { createReadStream, createWriteStream } from 'node:fs';
import { access, constants, copyFile, mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import path from 'node:path';
import { config } from '../config.js';

// Abstraction over media storage so local disk (dev) can be swapped for an
// S3-compatible object store without touching route/business code. Keys are
// server-generated relative paths like "videos/<uuid>.mp4" — never derived
// from user input.
export interface StorageAdapter {
  /** Stream `source` into storage under `key`. Returns bytes written. */
  save(key: string, source: Readable): Promise<number>;
  /** Move an object to a new key (rename when possible, copy otherwise). */
  move(fromKey: string, toKey: string): Promise<void>;
  /** Byte-range read stream (inclusive start/end, like HTTP Range). */
  createReadStream(key: string, opts?: { start?: number; end?: number }): Readable;
  size(key: string): Promise<number>;
  delete(key: string): Promise<void>;
  /** Readiness probe: rejects when the store cannot accept writes. */
  checkWritable(): Promise<void>;
  /**
   * Bytes still available to new objects, or `null` when the backend has no
   * meaningful local limit (an object store). Uploads keep a free-space floor
   * (MEDIA_MIN_FREE_GB) because local media shares its disk with PostgreSQL.
   */
  freeBytes(): Promise<number | null>;
  /**
   * Deletes the objects directly under `prefix` (e.g. `tmp`) last modified
   * more than `olderThanMs` ago — abandoned upload spool files. Returns how
   * many were removed.
   */
  sweep(prefix: string, olderThanMs: number): Promise<number>;
  /**
   * Resolve a key to a local path for ffprobe/ffmpeg processing.
   *
   * A remote object-store adapter must materialize the object in a bounded
   * local working directory and return that path. Keeping this operation in
   * the contract prevents upload code from depending on an implementation-
   * only LocalStorageAdapter method.
   */
  absolutePath(key: string): string;
}

export class LocalStorageAdapter implements StorageAdapter {
  constructor(private rootDir: string) {}

  // Defense-in-depth: keys are server-generated, but resolve + prefix-check
  // anyway so a bug elsewhere can never traverse outside the upload root.
  private resolve(key: string): string {
    const abs = path.resolve(this.rootDir, key);
    const root = path.resolve(this.rootDir);
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      throw new Error(`Storage key escapes root: ${key}`);
    }
    return abs;
  }

  async save(key: string, source: Readable): Promise<number> {
    const abs = this.resolve(key);
    await mkdir(path.dirname(abs), { recursive: true });
    let bytes = 0;
    source.on('data', (chunk: Buffer) => (bytes += chunk.length));
    await pipeline(source, createWriteStream(abs, { flags: 'wx' }));
    return bytes;
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    const from = this.resolve(fromKey);
    const to = this.resolve(toKey);
    await mkdir(path.dirname(to), { recursive: true });
    try {
      await rename(from, to);
    } catch (err) {
      // Temp and final directories on different filesystems: fall back to a
      // copy, then remove the source.
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
      await copyFile(from, to, constants.COPYFILE_EXCL);
      await rm(from, { force: true });
    }
  }

  createReadStream(key: string, opts?: { start?: number; end?: number }): Readable {
    return createReadStream(this.resolve(key), opts);
  }

  async size(key: string): Promise<number> {
    return (await stat(this.resolve(key))).size;
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  async checkWritable(): Promise<void> {
    await access(path.resolve(this.rootDir), constants.W_OK);
  }

  async freeBytes(): Promise<number | null> {
    const root = path.resolve(this.rootDir);
    await mkdir(root, { recursive: true });
    const fs = await statfs(root);
    // bavail: blocks available to unprivileged users (what the API can use).
    return fs.bavail * fs.bsize;
  }

  async sweep(prefix: string, olderThanMs: number): Promise<number> {
    const dir = this.resolve(prefix);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw err;
    }
    const cutoff = Date.now() - olderThanMs;
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const file = path.join(dir, entry.name);
      // mtime, not ctime: an upload still streaming keeps touching its file,
      // so only spool files nobody has written to for olderThanMs qualify.
      const info = await stat(file).catch(() => null);
      if (!info || info.mtimeMs >= cutoff) continue;
      await rm(file, { force: true });
      removed += 1;
    }
    return removed;
  }

  absolutePath(key: string): string {
    return this.resolve(key);
  }
}

/** First `bytes` of an object, via the adapter's ranged read (may be shorter). */
export async function readHead(adapter: StorageAdapter, key: string, bytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of adapter.createReadStream(key, { start: 0, end: bytes - 1 })) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).subarray(0, bytes);
}

export const storage = new LocalStorageAdapter(path.resolve(config.UPLOAD_DIR));
