import type { ReactNode } from "react";

/** Line icons on a 24×24 grid, drawn in the text colour. */
const PATHS = {
  chat: <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.6-2.9A7.5 7.5 0 1 1 20 11.5Z" />,
  history: <><path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5" /><path d="M4 4.5v4h4M12 8v4.2l2.8 1.8" /></>,
  wallet: <><rect x="3.5" y="6" width="17" height="13" rx="3" /><path d="M3.5 10h17M15.5 14.5h1.5" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12 3.5v2.3M12 18.2v2.3M3.5 12h2.3M18.2 12h2.3M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18" /><circle cx="12" cy="12" r="6.2" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  sparkle: <path d="M11 4.5 12.8 10l5.7 2-5.7 2L11 19.5 9.2 14l-5.7-2 5.7-2L11 4.5ZM18.5 3.5v4M16.5 5.5h4" />,
  sidebar: <><rect x="4" y="5" width="16" height="14" rx="3" /><path d="M9.5 5v14" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  mic: <><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" /></>,
  send: <path d="M20.5 3.5 10.5 13.5M20.5 3.5l-6 17-4-7-7-4 17-6Z" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />,
  user: <><circle cx="12" cy="8.5" r="3.5" /><path d="M5.5 19.5c.6-3.4 3.2-5 6.5-5s5.9 1.6 6.5 5" /></>,
  mail: <><rect x="3.5" y="5.5" width="17" height="13" rx="2.5" /><path d="m4.5 7.5 7.5 5.5 7.5-5.5" /></>,
  calendar: <><rect x="4" y="5.5" width="16" height="14.5" rx="2.5" /><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" /></>,
  code: <path d="m8 7.5-4.5 4.5L8 16.5M16 7.5l4.5 4.5-4.5 4.5M13.5 5.5l-3 13" />,
  bars: <path d="M5 19.5v-5h3v5zM10.5 19.5v-9h3v9zM16 19.5v-14h3v14z" />,
  search: <><circle cx="11" cy="11" r="6" /><path d="m15.5 15.5 4.5 4.5" /></>,
  more: <path d="M6 12h.01M12 12h.01M18 12h.01" strokeWidth="2.6" />,
  copy: <><rect x="8.5" y="8.5" width="11" height="11.5" rx="2.5" /><path d="M15.5 8.5V6.5A2.5 2.5 0 0 0 13 4H7a2.5 2.5 0 0 0-2.5 2.5V13A2.5 2.5 0 0 0 7 15.5h1.5" /></>,
  check: <path d="m5.5 12.5 4.5 4.5 8.5-10" />,
  shield: <path d="M12 3.5 19 6v5.5c0 4.3-2.9 7.3-7 9-4.1-1.7-7-4.7-7-9V6l7-2.5ZM9 12l2.2 2.2L15.2 10" />,
  trash: <path d="M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.5 10.5v5.5M13.5 10.5v5.5" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

const RAYS = Array.from({ length: 12 }, (_, i) => (i * Math.PI) / 6 + 0.1);

/** The coral starburst. */
export function Burst({ size = 30 }: { size?: number }) {
  return (
    <svg className="burst" width={size} height={size} viewBox="-12 -12 24 24" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
      {RAYS.map((a, i) => {
        const r = i % 2 ? 9.3 : 10.7;
        return <line key={i} x1={Math.cos(a) * 1.5} y1={Math.sin(a) * 1.5} x2={Math.cos(a) * r} y2={Math.sin(a) * r} />;
      })}
    </svg>
  );
}
