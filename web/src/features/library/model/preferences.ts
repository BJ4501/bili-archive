import { useState } from 'react';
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
