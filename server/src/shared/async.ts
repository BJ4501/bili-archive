/** 串行化跨 await 的账号和指纹更新，不占用 SQLite 写事务。 */
export class Mutex {
  private tail = Promise.resolve();

  /** 等待前一任务释放后执行；任务异常传给调用方，不阻塞后续等待者。 */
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

/** 广播给当前等待者；没有等待者时不缓存通知，调用方醒来后须重新检查条件。 */
export class Notification {
  private readonly waiters = new Set<() => void>();

  notify(): void {
    for (const wake of this.waiters) wake();
  }

  /** 通知或超时均正常返回，取消则以信号原因拒绝；每次结束都移除监听与计时器。 */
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
      // Node 的定时器使用 32 位有符号毫秒值，超大延迟不能直接传入。
      if (Number.isFinite(seconds)) timer = setTimeout(wake, Math.min(2 ** 31 - 1, Math.max(0, seconds * 1000)));
    });
  }
}
