import { useId, type ReactNode } from "react";

export function BrandMark({ size }: { size: number }) {
  return <svg className="brand-mark" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
    <rect x=".5" y=".5" width="47" height="47" rx="9.5" fill="var(--bg-elevated)" stroke="var(--border-strong)" />
    <g fill="none" stroke="var(--ink-primary)" strokeWidth="1.6">
      <rect x="12" y="9" width="24" height="30" rx="2" />
      <path d="M18 9v30" />
    </g>
    <path d="M22 19h10m-10 5h7" fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
  </svg>;
}

const paths = {
  plus: <path d="M12 5v14M5 12h14" />,
  search: <><circle cx="10.8" cy="10.8" r="5.8" /><path d="m15 15 4 4" /></>,
  chevron: <path d="m9 6 6 6-6 6" />,
  note: <><path d="M6 3.5h8l4 4V20H6zM14 3.5V8h4M9 12h6m-6 4h6" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  dots: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />,
  logout: <path d="M10 5H5v14h5m4-3 4-4-4-4m-5 4h9" />,
  lock: <><rect x="5.5" y="10" width="13" height="10" rx="2" /><path d="M8 10V7a4 4 0 1 1 8 0v3" /></>,
  refresh: <path d="M19 10a7 7 0 1 0-.9 6M19 5v5h-5" />,
  copy: <><rect x="8" y="8" width="11" height="12" rx="2" /><path d="M15 5H7a2 2 0 0 0-2 2v9" /></>,
  archive: <path d="M4 5h16v4H4zM6 9v10h12V9m-8 4h4" />,
  callout: <><path d="M4 5h16v11H9l-5 3zM12 8v2m0 3h.01" /></>,
  database: <><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v12a7 3 0 0 0 14 0V6M5 12a7 3 0 0 0 14 0" /></>,
  bookmark: <path d="M7 4h10v16l-5-4-5 4z" />,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9" cy="9" r="1" /><path d="m4 16 4-3 3 2 4-5 5 6" /></>,
  bold: <path d="M8 12h5a3.5 3.5 0 0 1 0 7H8V5h4a3.5 3.5 0 0 1 0 7H8" />,
  italic: <path d="M11 5h7m-12 14h7m2-14L9 19" />,
  code: <path d="m8 8-4 4 4 4m8-8 4 4-4 4m-3-10-2 12" />,
  checklist: <path d="m4 7 2 2 3-4m3 2h8M4 14h5v5H4zm8 2h8" />,
  list: <path d="M5 7h.01M5 12h.01M5 17h.01M9 7h10m-10 5h10m-10 5h10" />,
  quote: <path d="M4 13h5v5H4v-5a6 6 0 0 1 5-6m5 6h5v5h-5v-5a6 6 0 0 1 5-6" />,
  divider: <path d="M4 12h16" />,
  link: <path d="m10 14 4-4m-5 6-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m0 6a3 3 0 0 0 4 0l4-4a3 3 0 0 0-4-4l-1 1" />,
} satisfies Record<string, ReactNode>;

export function Icon({ name, className }: { name: keyof typeof paths; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export function MenuIcon({ open }: { open: boolean }) {
  return <svg className="menu-icon" data-open={open} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <path d="M5 7h14" /><path d="M5 12h14" /><path d="M5 17h14" />
  </svg>;
}

export function ThemeIcon({ dark }: { dark: boolean }) {
  const mask = useId();
  return <svg className="theme-icon" data-dark={dark} viewBox="0 0 24 24" aria-hidden="true">
    <defs><mask id={mask}>
      <rect width="24" height="24" fill="white" />
      <circle className="theme-cutout" cx="12" cy="12" r="5.8" fill="black" />
    </mask></defs>
    <g mask={`url(#${mask})`}><circle className="theme-core" cx="12" cy="12" r="5" fill="currentColor" /></g>
    <path className="theme-rays" d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"
      stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>;
}
