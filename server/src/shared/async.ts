/** 串行化跨 await 的账号和指纹更新，不占用 SQLite 写事务。 */
export class Mutex {
  private tail = Promise.resolve();

  async run<T>(work: () => Promise<T> | T): Promise<T> {
    const preceding = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await preceding;
    try {
      return await work();
    } finally {
      release();
    }
  }
}

export class Notification {
  private readonly waiters = new Set<() => void>();

  notify(): void {
    for (const wake of this.waiters) wake();
  }

  wait(seconds = Infinity, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        signal?.removeEventListener('abort', abort);
      };
      const wake = () => {
        cleanup();
        resolve();
      };
      const abort = () => {
        cleanup();
        reject(signal?.reason);
      };
      this.waiters.add(wake);
      signal?.addEventListener('abort', abort, { once: true });
      if (Number.isFinite(seconds)) timer = setTimeout(wake, Math.min(2 ** 31 - 1, Math.max(0, seconds * 1000)));
    });
  }
}
