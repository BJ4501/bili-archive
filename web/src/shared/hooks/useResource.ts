import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '@/api/client';
import { describeError } from '@/shared/lib/errors';

export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, key: string | number = '') {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loader = useRef(load);
  const controller = useRef<AbortController | null>(null);
  const active = useRef(false);

  useLayoutEffect(() => {
    loader.current = load;
  }, [load]);

  const reload = useCallback(async (): Promise<void> => {
    if (!active.current) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setLoading(true);
    setError(null);
    try {
      const value = await loader.current(current.signal);
      if (controller.current === current && !current.signal.aborted) setData(value);
    } catch (error) {
      if (controller.current !== current || current.signal.aborted) return;
      if (!(error instanceof ApiError && error.status === 401)) setError(describeError(error));
    } finally {
      if (controller.current === current && !current.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    active.current = true;
    void reload();
    return () => {
      active.current = false;
      controller.current?.abort();
      controller.current = null;
    };
  }, [key, reload]);

  return { data, setData, error, loading, reload };
}
