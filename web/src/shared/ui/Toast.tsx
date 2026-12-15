import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import Icon from './Icon';

export type Notice = { message: string; job?: number; tone?: 'success' | 'warning' | 'error'; duration?: number };
const ToastContext = createContext<(notice: Notice) => void>(() => {});
export const useToast = () => useContext(ToastContext);

function Toast({ notice, close }: { notice: Notice; close: () => void }) {
  const { message, job, tone = 'success' } = notice;
  const [paused, setPaused] = useState(false);
  const [host, setHost] = useState<Element | null>(null);
  useLayoutEffect(() => {
    const modal = Array.from(document.querySelectorAll('dialog:modal')).at(-1);
    setHost(modal ?? document.body);
    modal?.addEventListener('close', close);
    return () => modal?.removeEventListener('close', close);
  }, [close]);
  useEffect(() => {
    if (paused || tone === 'error') return;
    const timer = setTimeout(close, notice.duration ?? (job || tone === 'warning' ? 5000 : 3000));
    return () => clearTimeout(timer);
  }, [paused, notice, tone, job, close]);
  if (!host) return null;
  const token = job ? '#' + job : '';
  const index = token ? message.lastIndexOf(token) : -1;
  return createPortal(
    <div
      className="ui-toast"
      data-tone={tone}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon name={tone === 'success' ? 'check' : 'alert'} />
      <div role={tone === 'error' ? 'alert' : 'status'}>
        {index < 0 ? message : message.slice(0, index)}
        {job && (
          <>
            {index < 0 ? ' ' : ''}
            <Link to={'/admin/jobs?q=%23' + job} onClick={close} aria-label={'查看任务 ' + token}>
              {token}
            </Link>
            {index >= 0 ? message.slice(index + token.length) : ''}
          </>
        )}
      </div>
      <button type="button" aria-label="关闭提示" onClick={close}>
        <Icon name="close" />
      </button>
    </div>,
    host,
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const id = useRef(0);
  const [current, setCurrent] = useState<(Notice & { id: number }) | null>(null);
  const notify = useCallback((notice: Notice) => setCurrent({ ...notice, id: ++id.current }), []);
  const close = useCallback(() => setCurrent(null), []);
  return (
    <ToastContext.Provider value={notify}>
      {children}
      {current && <Toast key={current.id} notice={current} close={close} />}
    </ToastContext.Provider>
  );
}
