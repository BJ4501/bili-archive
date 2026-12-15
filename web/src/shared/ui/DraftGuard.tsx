import { createContext, useContext, useLayoutEffect, useCallback, useState, type ReactNode } from 'react';
import { useBeforeUnload, useBlocker, useLocation } from 'react-router';
import { ConfirmDialog } from './Dialog';

type Action = () => void;
const DraftContext = createContext<{ setDirty: (dirty: boolean) => void; guard: (action: Action) => void }>({
  setDirty: () => {},
  guard: (action: Action) => action(),
});

export function useDraftGuard(dirty: boolean) {
  const { setDirty, guard } = useContext(DraftContext);
  useLayoutEffect(() => {
    setDirty(dirty);
    return () => setDirty(false);
  }, [dirty, setDirty]);
  return guard;
}

export function useGuardedAction() {
  return useContext(DraftContext).guard;
}

export function DraftProvider({ children }: { children: ReactNode }) {
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<Action | null>(null);
  const { pathname } = useLocation();
  const blocker = useBlocker(
    ({ nextLocation }) => dirty && nextLocation.pathname !== pathname && nextLocation.pathname !== '/login',
  );
  useBeforeUnload(
    useCallback(
      (event) => {
        if (dirty) {
          event.preventDefault();
          event.returnValue = true;
        }
      },
      [dirty],
    ),
  );
  const guard = useCallback(
    (action: Action) => {
      if (dirty) setPending(() => action);
      else action();
    },
    [dirty],
  );
  function finish(discard: boolean) {
    setPending(null);
    if (blocker.state === 'blocked') {
      if (discard) blocker.proceed();
      else blocker.reset();
    } else if (discard) pending?.();
  }
  return (
    <DraftContext.Provider value={{ setDirty, guard }}>
      {children}
      {(blocker.state === 'blocked' || pending) && (
        <ConfirmDialog
          open
          title="放弃未保存的修改？"
          danger
          cancelLabel="继续编辑"
          confirmLabel="放弃修改"
          onClose={() => finish(false)}
          onConfirm={() => finish(true)}
        >
          当前修改尚未保存，放弃后将无法恢复。
        </ConfirmDialog>
      )}
    </DraftContext.Provider>
  );
}
