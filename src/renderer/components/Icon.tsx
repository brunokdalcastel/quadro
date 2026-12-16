import type { ReactElement } from 'react';

/** Hand-drawn 16×16 line icons (1.5 px stroke, currentColor). */
const PATHS = {
  panelLeft: (
    <>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2" />
      <path d="M6 2.75v10.5" />
    </>
  ),
  panelRight: (
    <>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2" />
      <path d="M10 2.75v10.5" />
    </>
  ),
  prompts: (
    <>
      <rect x="3.25" y="2.25" width="9.5" height="11.5" rx="1.5" />
      <path d="M5.75 5.5h4.5M5.75 8h4.5M5.75 10.5h2.5" />
    </>
  ),
  gear: (
    <>
      <circle cx="8" cy="8" r="2.1" />
      <path d="M8 1.75v1.6M8 12.65v1.6M14.25 8h-1.6M3.35 8h-1.6M12.42 3.58l-1.13 1.13M4.71 11.29l-1.13 1.13M12.42 12.42l-1.13-1.13M4.71 4.71 3.58 3.58" />
      <circle cx="8" cy="8" r="4.6" />
    </>
  ),
  minimize: <path d="M3.5 8h9" />,
  maximize: <rect x="3.5" y="3.5" width="9" height="9" rx="1" />,
  restore: (
    <>
      <rect x="3" y="5.25" width="7.75" height="7.75" rx="1" />
      <path d="M5.25 5.25V4a1 1 0 0 1 1-1H12a1 1 0 0 1 1 1v5.75a1 1 0 0 1-1 1h-1.25" />
    </>
  ),
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  plus: <path d="M8 3.25v9.5M3.25 8h9.5" />,
  minus: <path d="M3.25 8h9.5" />,
  expand: <path d="M9.5 2.75h3.75V6.5M6.5 13.25H2.75V9.5M13.25 2.75 9 7M2.75 13.25 7 9" />,
  swap: <path d="M3 5.5h9.5L10 3M13 10.5H3.5L6 13" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1.5" />,
  play: <path d="M5 3.5v9l7.5-4.5z" />,
  clip: <path d="M12.6 7.4 8 12a3 3 0 0 1-4.24-4.24l5.1-5.1a2 2 0 0 1 2.83 2.83L6.6 10.6a1 1 0 0 1-1.42-1.42L9.6 4.77" />,
  send: <path d="M2.75 8 13.25 3l-3.5 10.25L7.5 8.5zM7.5 8.5l5.75-5.5" />,
  wrench: <path d="M10.2 2.4a3.25 3.25 0 0 0-3.9 4.27L2.6 10.4a1.4 1.4 0 0 0 2 2l3.72-3.71A3.25 3.25 0 0 0 12.6 4.8l-1.95 1.95-1.6-.4-.4-1.6z" />,
  chevronDown: <path d="M4.5 6.25 8 9.75l3.5-3.5" />,
  chevronUp: <path d="M4.5 9.75 8 6.25l3.5 3.5" />,
  chevronRight: <path d="M6.25 4.5 9.75 8l-3.5 3.5" />,
  history: (
    <>
      <path d="M2.75 8a5.25 5.25 0 1 0 1.54-3.71L2.75 5.8" />
      <path d="M2.75 3v2.8h2.8M8 5.25V8l1.9 1.25" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.25" />
      <path d="m10.2 10.2 3.05 3.05" />
    </>
  ),
  bell: <path d="M4.25 11.25V7.5a3.75 3.75 0 0 1 7.5 0v3.75l1 1.25H3.25zM6.75 14h2.5" />,
  pencil: <path d="M10.5 2.75 13.25 5.5 6 12.75H3.25V10z" />,
  copy: (
    <>
      <rect x="5.25" y="5.25" width="8" height="8" rx="1.5" />
      <path d="M10.75 5.25V4.25a1.5 1.5 0 0 0-1.5-1.5h-5a1.5 1.5 0 0 0-1.5 1.5v5a1.5 1.5 0 0 0 1.5 1.5h1" />
    </>
  ),
  check: <path d="m3.5 8.5 3 3 6-7" />,
  download: <path d="M8 2.75v7.5M4.75 7 8 10.25 11.25 7M3 13.25h10" />,
  bookmark: <path d="M4.75 2.75h6.5v10.5L8 10.75l-3.25 2.5z" />,
  eraser: <path d="M9.2 2.9 13.1 6.8 7.4 12.5H4.6L2.9 10.8a1.2 1.2 0 0 1 0-1.7zM6.2 5.9l3.9 3.9M7.4 12.5h5.85" />,
  grip: <path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" />,
  plug: <path d="M6 2.75v3M10 2.75v3M4.25 5.75h7.5v2a3.75 3.75 0 0 1-7.5 0zM8 11.5v1.75" />,
} satisfies Record<string, ReactElement>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={`icon${className ? ` ${className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}
