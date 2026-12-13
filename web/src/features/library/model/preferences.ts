import { useLayoutEffect, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router';

type View = 'grid' | 'list';
const viewKey = 'bili-archive.library.view';
let fallback: View = 'grid';
export function useLibraryView() {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(viewKey) === 'list' ? 'list' : 'grid';
    } catch {
      return fallback;
    }
  });
  return [
    view,
    (next: View) => {
      setView(next);
      fallback = next;
      try {
        localStorage.setItem(viewKey, next);
      } catch {
        return;
      }
    },
  ] as const;
}

const positions = new Map<string, number>();
export function useLibraryScroll(ready: boolean) {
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
