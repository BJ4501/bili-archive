import type { ComponentProps } from 'react';

const paths = {
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  menu: 'M4 6h16M4 12h16M4 18h16',
  library: 'M4 4h16v16H4zM9 4v16M13 8h4M13 12h4',
  search: 'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  folder: 'M3 7V5h6l2 3h10v12H3z',
  chart: 'M4 3v17h17M8 15v-4M13 15V7M18 15v-8',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  account: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-3a8 8 0 0 1 16 0v3',
  exclude: 'M5 5l14 14M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  settings: 'M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M10 15v6',
  key: 'M14 10a5 5 0 1 1-10 0 5 5 0 0 1 10 0m0 0h7m-3 0v4m3-4v3',
  log: 'M5 3h14v18H5zM8 7h8M8 11h8M8 15h5',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  list: 'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1',
  filter: 'M3 4h18l-7 8v7l-4 2v-9z',
  left: 'm15 5-7 7 7 7',
  right: 'm9 5 7 7-7 7',
  down: 'm5 9 7 7 7-7',
  close: 'm6 6 12 12M6 18 18 6',
  plus: 'M12 5v14M5 12h14',
  check: 'm5 12 4 4L19 6',
  clock: 'M12 7v5l3 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  refresh: 'M20 7V3l-3 3A8 8 0 0 0 4 8M4 17v4l3-3a8 8 0 0 0 13-2M20 3h-5M4 21h5',
  logout: 'M9 4H4v16h5M10 12h11m-4-4 4 4-4 4',
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  play: 'm9 5 11 7-11 7z',
  pause: 'M8 5v14M16 5v14',
  volume: 'M3 9h4l5-5v16l-5-5H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14',
  muted: 'M3 9h4l5-5v16l-5-5H3zM17 9l5 6m0-6-5 6',
  fullscreen: 'M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5',
  restore: 'M3 8h5V3m8 0v5h5M3 16h5v5m8 0v-5h5',
  bell: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  alert: 'M12 3 2 21h20zM12 9v5m0 3v1',
} as const;

export type IconName = keyof typeof paths;

export default function Icon({ name, className = '', ...props }: ComponentProps<'svg'> & { name: IconName }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`icon ${className}`}
      {...props}
    >
      <path d={paths[name]} />
    </svg>
  );
}
