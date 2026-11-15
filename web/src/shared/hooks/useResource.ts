import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '@/api/client';
import { describeError } from '@/shared/lib/errors';

/**
 * 以 key 控制重载，刷新期间保留旧数据；取消旧请求并忽略迟到的结果。
 * 更换 load 本身不会触发请求，调用方需将查询条件编码到 key。
 */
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
      // 部分加载器可能忽略取消信号，仍需核对请求身份。
      if (controller.current === current && !current.signal.aborted) setData(value);
    } catch (error) {
      if (controller.current !== current || current.signal.aborted) return;
      // 401 已交由全局处理器跳转，不再作为页面错误展示。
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
