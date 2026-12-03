import { useId, useState, type ReactNode } from "react";

export function BrandMark({ size }: { size: number }) {
  return <img className="brand-mark" width={size} height={size} src={import.meta.env.BASE_URL + "icons/icon.svg"} alt="" />;
}

const NOTION_ICON = /^https:\/\/(?:www\.)?notion\.so\/icons\/[\w-]+_([a-z]+)\.svg(?:\?.*)?$/i;

export function PageIcon({ title, icon, inbox, folder, expanded }: {
  title: string; icon: string | null; inbox: boolean; folder: boolean; expanded: boolean;
}) {
  const [failed, setFailed] = useState<string>();
  if (icon) {
    if (!/^https?:\/\//i.test(icon)) return <span className="tree-emoji" aria-hidden="true">{icon}</span>;
    const tone = NOTION_ICON.exec(icon)?.[1];
    const notion = tone ? (/^(gray|lightgray)$/i.test(tone) ? "neutral" : "color") : undefined;
    if (failed !== icon) return <img key={icon} className="tree-icon-img" data-notion={notion} src={icon} width={19} height={19} alt=""
      loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(icon)} />;
  }

  let artwork: ReactNode;
  let hue: "blue" | "green" | "amber" | undefined;
  if (inbox || /inbox/i.test(title)) {
    hue = "blue";
    artwork = <>
      <path className="page-icon-fill" d="M3 12l3-7h12l3 7v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M3 12h5l1.5 3h5l1.5-3h5M9 8h6" />
    </>;
  } else if (/private|vault|creds/i.test(title)) {
    hue = "amber";
    artwork = <>
      <path className="page-icon-fill" d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path className="page-icon-facet" d="M8.5 12h7v4.5h-7zm1.5 0v-1.5a2 2 0 0 1 4 0V12m-2 2v.6" />
    </>;
  } else if (/public|cms|publish/i.test(title)) {
    hue = "green";
    artwork = <>
      <path className="page-icon-fill" d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <circle className="page-icon-facet" cx="12.5" cy="13" r="4" />
      <path d="M8.5 13h8m-4-4c-2 2-2 6 0 8m0-8c2 2 2 6 0 8" />
    </>;
  } else if (folder) {
    artwork = expanded ? <>
      <path className="page-icon-fill" d="M3 18V7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1" />
      <path className="page-icon-facet" d="M6 10.5h14.5a1 1 0 0 1 .95 1.3l-1.8 5.5a2.5 2.5 0 0 1-2.4 1.7H4.2a1.2 1.2 0 0 1-1.1-1.65l2-5.65a1 1 0 0 1 .9-1.2Z" />
      <path d="M8 14h5" />
    </> : <>
      <path className="page-icon-fill" d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path className="page-icon-facet" d="M3 10h18v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M7 14h5" />
    </>;
  } else {
    let detail: string;
    if (/checklist|to do/i.test(title)) {
      hue = "green";
      detail = "m8 13 1 1 2-2m2 2h2m-7 3h7";
    } else if (/\bcode\b|scripts/i.test(title)) {
      hue = "blue";
      detail = "m10 12-2 2 2 2m3-4 2 2-2 2";
    } else if (/journal|diary/i.test(title)) {
      hue = "amber";
      detail = "M10 11v6m2-5h3m-3 3h2";
    } else {
      detail = "M8 12h7m-7 3.5h5";
    }
    artwork = <>
      <path className="page-icon-fill" d="M7 3.5h6.5l4.5 4.5v10.5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z" />
      <path className="page-icon-facet" d="M13.5 3.5V7a1 1 0 0 0 1 1H18" />
      <path d={detail} />
    </>;
  }

  return <svg className="page-icon" data-hue={hue} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{artwork}</svg>;
}

const paths = {
  plus: <path d="M12 5v14M5 12h14" />,
  edit: <path d="M13.5 6.5 17.5 10.5M5 19l4.5-1 9.9-9.9a1.8 1.8 0 0 0 0-2.6l-.9-.9a1.8 1.8 0 0 0-2.6 0L6 14.5 5 19z" />,
  check: <path d="m5 12 4 4L19 6" />,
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
  external: <path d="M13 5h6v6m0-6-8 8m-1-7H5v13h13v-5" />,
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
