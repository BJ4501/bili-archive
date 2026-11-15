import { useCallback, useEffect, useRef, useState } from 'react';
import { describeError } from '@/shared/lib/errors';

export function useAction() {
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

  const run = useCallback(async (task: () => Promise<string | void>): Promise<boolean> => {
    if (!active.current || running.current) return false;
    running.current = true;
    setBusy(true);
    setMessage(null);
    setFailure(null);
    try {
      const result = await task();
      if (active.current) setMessage(result ?? null);
      return active.current;
    } catch (error) {
      if (active.current) setFailure(describeError(error));
      return false;
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  }, []);

  return { busy, message, failure, setFailure, run };
}
