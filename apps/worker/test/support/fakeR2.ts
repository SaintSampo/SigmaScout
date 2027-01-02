/** The one in-memory R2 bucket the Worker tests share, with etags and conditional puts. */
import type { SharedLogEntry } from "./fakeD1.js";

export interface FakeConditional {
  etagMatches?: string;
  etagDoesNotMatch?: string;
}

export interface FakePutOptions {
  onlyIf?: FakeConditional;
  httpMetadata?: { contentType?: string; cacheControl?: string };
}

export class FakeR2Object {
  constructor(
    private readonly value: string,
    readonly etag: string
  ) {}
  async text(): Promise<string> {
    return this.value;
  }
}

export class FakeR2Bucket {
  getCallCount = 0;
  /** Attempts, not successes: a rejected put still counts. */
  putCallCount = 0;
  gets: string[] = [];
  puts: { key: string; body: string }[] = [];
  /** The options of every put that landed, in the same order as `puts`. */
  putOptions: (FakePutOptions | undefined)[] = [];
  /** Keys whose conditional put was refused. */
  readonly refused: string[] = [];
  readonly store = new Map<string, string>();
  readonly etags = new Map<string, string>();

  /** Every put rejects with this error. */
  rejectPutsWith: Error | null = null;
  rejectPutsForKeyPrefix: string | null = null;
  failPutsWithPrefix: string | undefined;
  failPutsForKey: string | undefined;
  /** Puts under the prefix succeed `remaining` more times, then reject. */
  failPutsAfter: { prefix: string; remaining: number } | undefined;
  /** Awaited at the top of `put`, before anything lands, so a test can hold a write in flight. */
  beforePut: ((key: string) => Promise<void>) | undefined;
  afterGet: ((key: string) => void) | undefined;

  #version = 0;
  readonly #sharedLog: SharedLogEntry[];

  constructor(sharedLog: SharedLogEntry[] = []) {
    this.#sharedLog = sharedLog;
  }

  async put(key: string, body: string, options?: FakePutOptions): Promise<{ key: string } | null> {
    if (this.beforePut !== undefined) await this.beforePut(key);
    this.putCallCount++;
    if (this.rejectPutsWith !== null) throw this.rejectPutsWith;
    if (this.rejectPutsForKeyPrefix !== null && key.startsWith(this.rejectPutsForKeyPrefix)) throw new Error(`fake R2 put rejected for ${key}`);
    if (key === this.failPutsForKey) throw new Error("simulated R2 put failure");
    if (this.failPutsWithPrefix !== undefined && key.startsWith(this.failPutsWithPrefix)) throw new Error(`R2 put failed: ${key}`);
    if (this.failPutsAfter !== undefined && key.startsWith(this.failPutsAfter.prefix)) {
      if (this.failPutsAfter.remaining === 0) throw new Error(`R2 put failed: ${key}`);
      this.failPutsAfter.remaining -= 1;
    }
    const onlyIf = options?.onlyIf;
    if (onlyIf !== undefined) {
      const current = this.etags.get(key);
      const ok = (onlyIf.etagMatches === undefined || onlyIf.etagMatches === current) && (onlyIf.etagDoesNotMatch !== "*" || current === undefined);
      if (!ok) {
        this.refused.push(key);
        return null;
      }
    }
    this.puts.push({ key, body });
    this.putOptions.push(options);
    this.seed(key, body);
    this.#sharedLog.push({ type: "r2-put", key });
    return { key };
  }

  async get(key: string): Promise<FakeR2Object | null> {
    this.getCallCount++;
    this.gets.push(key);
    const value = this.store.get(key);
    const object = value === undefined ? null : new FakeR2Object(value, this.etags.get(key)!);
    this.afterGet?.(key);
    return object;
  }

  /** Load an object as if an earlier tick or an offline publish wrote it. Not counted as a put. */
  seed(key: string, body: string): void {
    this.#version += 1;
    this.store.set(key, body);
    this.etags.set(key, `etag-${this.#version}`);
  }

  peek(key: string): string | undefined {
    return this.store.get(key);
  }
}
