/**
 * Records that are saved in one memory file at the same time share one write. Each write of the file reads, seals and replaces the whole document, so
 * the records that wait while one write runs go to disk together with the next one. A caller is told only when its own record is on disk.
 */

interface WaitingPut {
  /** Puts the record in the document that is being written. `again`: a write that held it failed, so it may be there already. */
  readonly apply: (again: boolean) => void;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  readonly until: number;
}

export class SharedMemoryPuts {
  private readonly waiting: WaitingPut[] = [];
  private writing = false;

  /** `write` publishes the document once: it calls what it is given inside the lock of the file, or fails. Each record waits `timeoutMs` for that lock. */
  constructor(
    private readonly write: (
      apply: () => void,
      options: { readonly lockTimeoutMs: number },
    ) => Promise<void>,
    private readonly timeoutMs: number,
  ) {}

  private joining: Promise<unknown> = Promise.resolve();

  /**
   * Settles when the record is on disk, or with the reason why it is not. `prepare` reads what the record needs and gives the change that puts it in the
   * document; the next record is prepared after it, so records are written in the order of the calls. It does not wait for the write of this one.
   */
  async put(prepare: () => Promise<(again: boolean) => void>): Promise<void> {
    const joined = this.joining.then(prepare).then((apply) => ({ onDisk: this.enqueue(apply) }));
    this.joining = joined.catch(() => undefined);
    await (await joined).onDisk;
  }

  private enqueue(apply: (again: boolean) => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.waiting.push({ apply, resolve, reject, until: performance.now() + this.timeoutMs });
      if (!this.writing) void this.writeAll();
    });
  }

  private async writeAll(): Promise<void> {
    this.writing = true;
    while (this.waiting.length > 0) await this.writeOnce();
    this.writing = false;
  }

  private async writeOnce(): Promise<void> {
    const first = this.waiting[0]!;
    const together: WaitingPut[] = [];
    try {
      await this.write(() => {
        together.push(...this.waiting.splice(0)); // all that came before the lock was taken
        for (const put of together) put.apply(false);
      }, remaining(first));
      for (const put of together) put.resolve();
    } catch (error) {
      // The lock was not taken, or the store refused before it: only the one that asked is told, and the next one asks for itself.
      if (together.length === 0) this.waiting.splice(this.waiting.indexOf(first), 1);
      if (together.length <= 1) return first.reject(error);
      // One of them can be the reason, so each is written alone, in order, and is told what happened to it.
      for (const put of together) {
        try {
          await this.write(() => put.apply(true), { lockTimeoutMs: this.timeoutMs });
          put.resolve();
        } catch (reason) {
          put.reject(reason);
        }
      }
    }
  }
}

const remaining = (put: WaitingPut): { readonly lockTimeoutMs: number } => ({
  lockTimeoutMs: Math.max(0, put.until - performance.now()),
});
