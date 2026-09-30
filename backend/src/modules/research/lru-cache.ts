// A small in-process LRU bounded by entry count and approximate bytes, with
// single-flight loading (concurrent misses share one load). Used for derived
// read-only data keyed by an experiment's version: every key embeds what makes
// the value stale, so replicas never need to invalidate each other; a local
// `deleteWhere` only frees memory sooner. Values that can also change without
// a new version (enrichment, platform video visibility) use `ttlMs`: an entry
// older than that is a miss.

export class ByteLruCache<V> {
  private readonly entries = new Map<string, { value: V; bytes: number; storedAt: number }>();
  private readonly loading = new Map<string, Promise<V>>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
    private readonly sizeOf: (value: V) => number,
    private readonly ttlMs = Number.POSITIVE_INFINITY,
  ) {}

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.storedAt >= this.ttlMs) {
      this.delete(key);
      return undefined;
    }
    // Refresh recency.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    const bytes = this.sizeOf(value);
    this.delete(key);
    // A value larger than the whole budget is served but not kept.
    if (bytes > this.maxBytes) return;
    this.entries.set(key, { value, bytes, storedAt: Date.now() });
    this.totalBytes += bytes;
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.delete(oldest.value);
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
  }

  deleteWhere(predicate: (key: string) => boolean): void {
    for (const key of Array.from(this.entries.keys())) if (predicate(key)) this.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  /** Returns the cached value or loads it once, however many callers miss at the same time. */
  async getOrLoad(key: string, load: () => Promise<V>): Promise<V> {
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    const pending = this.loading.get(key);
    if (pending) return pending;
    const promise = load()
      .then((value) => {
        this.set(key, value);
        return value;
      })
      .finally(() => {
        this.loading.delete(key);
      });
    this.loading.set(key, promise);
    return promise;
  }

  stats(): { entries: number; bytes: number } {
    return { entries: this.entries.size, bytes: this.totalBytes };
  }
}
