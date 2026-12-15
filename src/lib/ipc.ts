import { invoke, convertFileSrc } from "@tauri-apps/api/core";

export interface Entry { name: string; path: string; isDir: boolean }
export interface Commit { id: string; summary: string; author: string; time: number; additions: number; deletions: number }
export interface RepoInfo { root: string; branch: string | null; relPath: string }
export interface StatusEntry { path: string; status: "A" | "M" | "D" | "R" }

export const ipc = {
  listDir: (path: string) => invoke<Entry[]>("list_dir", { path }),
  listFiles: (root: string) => invoke<string[]>("list_files", { root }),
  readText: (path: string) => invoke<string>("read_text", { path }),
  readBytes: async (path: string) => new Uint8Array(await invoke<ArrayBuffer>("read_bytes", { path })),
  writeText: (path: string, content: string) => invoke<void>("write_text", { path, content }),
  createFile: (path: string) => invoke<void>("create_file", { path }),
  createDir: (path: string) => invoke<void>("create_dir", { path }),
  rename: (from: string, to: string) => invoke<void>("rename_path", { from, to }),
  copy: (from: string, to: string) => invoke<void>("copy_path", { from, to }),
  trash: (path: string) => invoke<void>("trash_path", { path }),
  reveal: (path: string) => invoke<void>("reveal_in_finder", { path }),
  writeBytes: (path: string, bytes: Uint8Array) =>
    invoke<void>("write_bytes", bytes, { headers: { "x-path": encodeURIComponent(path) } }),
  jpegToPdf: (path: string, jpeg: Uint8Array, width: number, height: number, scale: number) =>
    invoke<void>("jpeg_to_pdf", jpeg, {
      headers: { "x-path": encodeURIComponent(path), "x-width": String(width), "x-height": String(height), "x-scale": String(scale) },
    }),
  pathKind: (path: string) => invoke<"dir" | "file" | null>("path_kind", { path }),
  exists: (path: string) => invoke<boolean>("path_exists", { path }),
  openInBrowser: (path: string) => invoke<void>("open_in_browser", { path }),
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  watch: (path: string) => invoke<void>("watch_dir", { path }),
  takePendingOpens: () => invoke<string[]>("take_pending_opens"),
  startupArgs: () => invoke<string[]>("startup_args"),

  gitInfo: (path: string) => invoke<RepoInfo | null>("git_info", { path }),
  gitHistory: (path: string, limit = 150) => invoke<Commit[]>("git_file_history", { path, limit }),
  gitFileAt: (path: string, commit: string) => invoke<string | null>("git_file_at", { path, commit }),
  gitFileBefore: (path: string, commit: string) => invoke<string | null>("git_file_before", { path, commit }),
  gitStatus: (root: string) => invoke<StatusEntry[]>("git_status", { root }),

  pdfDelete: (path: string, pages: number[], out: string) => invoke<void>("pdf_delete_pages", { path, pages, out }),
  pdfExtract: (path: string, pages: number[], out: string) => invoke<void>("pdf_extract_pages", { path, pages, out }),
  pdfRotate: (path: string, pages: number[], degrees: number, out: string) =>
    invoke<void>("pdf_rotate_pages", { path, pages, degrees, out }),
  pdfMerge: (paths: string[], out: string) => invoke<void>("pdf_merge", { paths, out }),
};

export const fileUrl = (path: string) => convertFileSrc(path);

export const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const dirname = (p: string) => p.slice(0, Math.max(1, p.lastIndexOf("/")));
export const extname = (p: string) => {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i + 1).toLowerCase() : "";
};

/** Resolve a link/src written inside a document relative to that document. */
export function resolvePath(docPath: string, ref: string): string {
  if (ref.startsWith("/")) return ref;
  const parts = dirname(docPath).split("/");
  for (const seg of decodeURI(ref).split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

export const isExternal = (s: string) => /^(https?:|data:|blob:|mailto:)/i.test(s);

export type Kind = "markdown" | "html" | "pdf" | "excalidraw" | "image" | "sheet" | "text";

const IMG = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]);
export function kindOf(path: string): Kind {
  const e = extname(path);
  if (path.endsWith(".excalidraw.md")) return "excalidraw"; // Obsidian Excalidraw plugin
  if (e === "md" || e === "markdown" || e === "mdx") return "markdown";
  if (e === "html" || e === "htm") return "html";
  if (e === "pdf") return "pdf";
  if (e === "xlsx" || e === "xlsm" || e === "xls" || e === "ods" || e === "csv") return "sheet";
  if (e === "excalidraw" || path.endsWith(".excalidraw.json")) return "excalidraw";
  if (IMG.has(e)) return "image";
  return "text";
}

export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  const d = (...a: A) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
  d.cancel = () => clearTimeout(t);
  d.flush = (...a: A) => {
    clearTimeout(t);
    fn(...a);
  };
  return d;
}
