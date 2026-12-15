// Tiny inline icon set (no icon font / library -> nothing extra to load at startup).
const P = (d: string) => (p: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={p.className}>
    <path d={d} />
  </svg>
);
export const I = {
  chevron: P("M9 6l6 6-6 6"),
  folder: P("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"),
  folderOpen: P("M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1H7.5a2 2 0 0 0-1.9 1.4L3 19zM3 19l2.6-7.6A2 2 0 0 1 7.5 10H21l-2.6 7.6a2 2 0 0 1-1.9 1.4z"),
  file: P("M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5"),
  md: P("M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M8 17v-5l2 2 2-2v5M15 12v5m-1.5-1.5L15 17l1.5-1.5"),
  pdf: P("M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M8 13h2a1.5 1.5 0 0 1 0 3H8v-5m6 5v-5h1a2.5 2.5 0 0 1 0 5z"),
  draw: P("M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"),
  html: P("M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M10 12l-2 2 2 2m4-4 2 2-2 2"),
  image: P("M4 5h16v14H4zM4 16l4-4 4 4 3-3 5 5M15 9.5a1 1 0 1 0 0-.01"),
  sidebar: P("M4 4h16v16H4zM9 4v16"),
  git: P("M6 3v12M18 9a3 3 0 1 0 0-.01M6 21a3 3 0 1 0 0-.01M18 9a9 9 0 0 1-9 9"),
  plus: P("M12 5v14M5 12h14"),
  newFolder: P("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 11v5m-2.5-2.5h5"),
  open: P("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"),
  x: P("M6 6l12 12M18 6L6 18"),
  zoomIn: P("M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4M11 8v6M8 11h6"),
  zoomOut: P("M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4M8 11h6"),
  rotate: P("M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"),
  trash: P("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"),
  scissors: P("M6 9a3 3 0 1 0 0-.01M6 21a3 3 0 1 0 0-.01M8.1 8.1 20 20M8.1 15.9 20 4"),
  merge: P("M7 3v6a5 5 0 0 0 5 5h0a5 5 0 0 1 5 5v2M17 3v6a5 5 0 0 1-2 4M4 6l3-3 3 3"),
  fit: P("M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"),
  eye: P("M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6"),
  code: P("M8 8l-4 4 4 4M16 8l4 4-4 4"),
  book: P("M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 21V5"),
  restore: P("M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"),
  refresh: P("M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"),
  search: P("M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4"),
  globe: P("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"),
  gear: P("M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"),
  download: P("M12 4v11m-5-5 5 5 5-5M5 20h14"),
  table: P("M4 5h16v14H4zM4 10h16M4 15h16M10 5v14"),
  target: P("M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3"),
  collapse: P("M7 4l5 5 5-5M7 20l5-5 5 5"),
  more: P("M5 12h.01M12 12h.01M19 12h.01"),
  diff: P("M6 3v12M18 9v12M3 6h6M15 18h6M18 3v3"),
};

import { kindOf } from "../lib/ipc";
export function FileIcon({ path, className = "ficon" }: { path: string; className?: string }) {
  const k = kindOf(path);
  const color =
    k === "markdown" ? "var(--blue)" : k === "pdf" ? "var(--red)" : k === "excalidraw" ? "var(--purple)"
      : k === "html" ? "var(--orange)" : k === "image" ? "var(--teal)" : k === "sheet" ? "var(--green)" : "var(--fg-dim)";
  const C = k === "markdown" ? I.md : k === "pdf" ? I.pdf : k === "excalidraw" ? I.draw : k === "html" ? I.html : k === "image" ? I.image : k === "sheet" ? I.table : I.file;
  return <span style={{ color, display: "inline-flex" }}><C className={className} /></span>;
}
