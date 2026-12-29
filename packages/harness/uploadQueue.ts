/**
 * Bounded upload queue with backpressure; the first error wins. `enqueue`
 * resolves when a task is accepted, so uploads run while the next artifact
 * builds and at most `maxPending` bodies are held. Retries belong to the task.
 * After the first error every `enqueue` and `drain` rejects with it and waiting
 * tasks are dropped. No unhandled rejections.
 */
export interface UploadQueueOptions {
  /** Tasks running at once. At least 1. */
  readonly concurrency: number;
  /** Defaults to `concurrency * 2`; at least `concurrency`. */
  readonly maxPending?: number;
}

type Task = () => Promise<void>;

export class UploadQueue {
  readonly #concurrency: number;
  readonly #maxPending: number;
  readonly #waiting: Task[] = [];
  #running = 0;
  #error: { readonly value: unknown } | undefined;
  #closed = false;
  /** `enqueue` callers blocked on backpressure. */
  #acceptWaiters: (() => void)[] = [];
  /** `drain` and `abandon` callers. */
  #idleWaiters: (() => void)[] = [];

  constructor(options: UploadQueueOptions) {
    const { concurrency } = options;
    const maxPending = options.maxPending ?? concurrency * 2;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error(`UploadQueue: concurrency must be an integer >= 1, got ${concurrency}`);
    }
    if (!Number.isInteger(maxPending) || maxPending < concurrency) {
      throw new Error(`UploadQueue: maxPending must be an integer >= concurrency (${concurrency}), got ${maxPending}`);
    }
    this.#concurrency = concurrency;
    this.#maxPending = maxPending;
  }

  /** Resolves on acceptance, not completion. */
  async enqueue(task: Task): Promise<void> {
    for (;;) {
      if (this.#error !== undefined) throw this.#error.value;
      if (this.#closed) throw new Error("UploadQueue: enqueue after abandon");
      if (this.#running + this.#waiting.length < this.#maxPending) break;
      await new Promise<void>((resolve) => this.#acceptWaiters.push(resolve));
    }
    this.#waiting.push(task);
    this.#pump();
  }

  /** Waits for all accepted tasks; rejects with the first error. */
  async drain(): Promise<void> {
    await this.#waitForIdle();
    if (this.#error !== undefined) throw this.#error.value;
  }

  /** Drops waiting tasks, refuses new ones and waits for running ones, ignoring outcomes. */
  async abandon(): Promise<void> {
    this.#closed = true;
    this.#waiting.length = 0;
    this.#wakeAcceptWaiters();
    await this.#waitForIdle();
  }

  #pump(): void {
    while (this.#running < this.#concurrency && this.#waiting.length > 0 && this.#error === undefined) {
      const task = this.#waiting.shift()!;
      this.#running++;
      void this.#run(task);
    }
  }

  async #run(task: Task): Promise<void> {
    try {
      await task();
    } catch (err) {
      if (this.#error === undefined) {
        this.#error = { value: err };
        this.#waiting.length = 0;
      }
    } finally {
      this.#running--;
      this.#wakeAcceptWaiters();
      this.#pump();
      if (this.#running === 0 && this.#waiting.length === 0) {
        const idle = this.#idleWaiters;
        this.#idleWaiters = [];
        for (const resolve of idle) resolve();
      }
    }
  }

  #wakeAcceptWaiters(): void {
    const waiters = this.#acceptWaiters;
    this.#acceptWaiters = [];
    for (const resolve of waiters) resolve();
  }

  #waitForIdle(): Promise<void> {
    if (this.#running === 0 && this.#waiting.length === 0) return Promise.resolve();
    return new Promise<void>((resolve) => this.#idleWaiters.push(resolve));
  }
}
