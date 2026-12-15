import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast, type Notice } from '@/shared/ui/Toast';
import { describeError } from '@/shared/lib/errors';

/**
 * 同一实例只执行一个操作；run 对失败、重复调用和卸载后的完成结果返回 false。
 * 卸载只停止状态回写，不会取消已经发出的业务请求。
 */
export function useAction(toast = false) {
  const notify = useToast();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const active = useRef(false);
  const running = useRef(false);

  useEffect(() => {
    active.current = true;

    return () => {
      active.current = false;
    };
  }, []);

  const run = useCallback(
    async (task: () => Promise<string | Notice | void>, reportFailure = false): Promise<boolean> => {
      if (!active.current || running.current) return false;

      // ref 同步加锁，覆盖 React 尚未提交 busy 状态时的连续点击。
      running.current = true;
      setBusy(true);
      setMessage(null);
      setFailure(null);

      try {
        const result = await task();
        if (active.current && result) {
          const notice = typeof result === 'string' ? { message: result } : result;
          if (toast) notify(notice);
          else setMessage(notice.message);
        }
        return active.current;
      } catch (error) {
        if (active.current) {
          const message = describeError(error);
          if (reportFailure) notify({ tone: 'error', message });
          else setFailure(message);
        }
        return false;
      } finally {
        running.current = false;
        if (active.current) setBusy(false);
      }
    },
    [notify, toast],
  );

  return { busy, message, failure, setFailure, run };
}
