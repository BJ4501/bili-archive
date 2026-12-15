import { useLayoutEffect, useEffect } from 'react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router';

const positions = new Map<string, number>();
export function useListScroll(ready: boolean) {
  const { key } = useLocation();
  const navigation = useNavigationType();
  useLayoutEffect(() => {
    if (!ready) return;
    if (navigation === 'POP' && positions.has(key)) window.scrollTo(0, positions.get(key)!);
    const save = () => positions.set(key, window.scrollY);
    if (positions.size >= 60) positions.delete(positions.keys().next().value!);
    save();
    window.addEventListener('scroll', save, { passive: true });
    return () => window.removeEventListener('scroll', save);
  }, [key, navigation, ready]);
}

export function usePageLimit(page: number, total: number | undefined, size: number) {
  const [params, setParams] = useSearchParams();
  const last = total === undefined ? null : Math.max(1, Math.ceil(total / size));
  useEffect(() => {
    if (last === null || page <= last) return;
    const next = new URLSearchParams(params);
    if (last === 1) next.delete('page');
    else next.set('page', String(last));
    setParams(next, { replace: true });
  }, [last, page, params, setParams]);
}
