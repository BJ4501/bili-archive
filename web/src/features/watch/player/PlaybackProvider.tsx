import {
  createContext,
  useContext,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import type { PageInfo } from '@/api/types';
import type { PageGroup } from '../model/pages';

export interface PlaybackSession {
  bvid: string;
  title: string;
  page: PageInfo;
  group: PageGroup;
  next?: number;
  autoStart: boolean;
  seek: { time: number; key: string } | null;
}

interface PlaybackState {
  continuous: boolean;
  setContinuous: (value: boolean) => void;
  session: PlaybackSession | null;
  setSession: Dispatch<SetStateAction<PlaybackSession | null>>;
}

const PlaybackContext = createContext<PlaybackState | null>(null);

export function usePlayback(): PlaybackState {
  const value = useContext(PlaybackContext);
  if (!value) throw new Error('PlaybackProvider is required');
  return value;
}

export default function PlaybackProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<PlaybackSession | null>(null);
  const [continuous, setContinuous] = useState(false);
  const value = useMemo(() => ({ session, setSession, continuous, setContinuous }), [session, continuous]);
  return <PlaybackContext.Provider value={value}>{children}</PlaybackContext.Provider>;
}
