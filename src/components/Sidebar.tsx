import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { confirmDanger } from "../lib/confirm";
import { useStore } from "../store";
import { ipc, basename, dirname, type Entry } from "../lib/ipc";
import { renameDoc } from "../lib/docs";
import { copyInto, moveInto, duplicate, trashMany, topLevel } from "../lib/fileOps";
import { I, FileIcon } from "./icons";

/**
 * Project tree modelled on JetBrains' Project view:
 * keyboard navigation + speed search, multi-select, cut/copy/paste, drag to move (⌥ = copy),
 * and the usual JetBrains keys (⇧F6 rename, ⌘⌫ delete, F5 copy to, F6 move to, ⌘D duplicate…).
 */

const ROW = 26;
const LS_AUTOSCROLL = "lumora:tree-autoscroll";
const LS_FOLDERS_FIRST = "lumora:tree-folders-first";

type Kind = "file" | "dir" | "draw" | "any";
type Row =
  | { t: "entry"; e: Entry; depth: number }
  | { t: "input"; dir: string; depth: number; kind: Kind; rename?: Entry };

interface Edit { dir: string; kind: Kind; rename?: Entry }
type Item = { label: string; hint?: string; run: () => void; danger?: boolean; off?: boolean } | "sep";
interface Menu { x: number; y: number; items: Item[]; title?: string }
interface Drag { paths: string[]; x: number; y: number; target: string | null; copy: boolean }

/** survives the sidebar being hidden / remounted */
let clipboard: { paths: string[]; cut: boolean } | null = null;

const readBool = (k: string, def: boolean) => {
  try { const v = localStorage.getItem(k); return v === null ? def : v === "1"; } catch { return def; }
};
const writeBool = (k: string, v: boolean) => { try { localStorage.setItem(k, v ? "1" : "0"); } catch { /* ignore */ } };

export async function pickFolder() {
  const dir = await openDialog({ directory: true, title: "Open folder" });
  if (typeof dir === "string") useStore.getState().openFolder(dir);
}

/** Expand every ancestor of `path` (loading listings as needed) so its row exists. */
async function expandTo(path: string) {
  const st = useStore.getState();
  const root = st.root;
  if (!root || !path.startsWith(root + "/")) return false;
  const chain: string[] = [];
  for (let d = dirname(path); d.length >= root.length; d = dirname(d)) {
    chain.unshift(d);
    if (d === root) break;
  }
  const expanded = { ...useStore.getState().expanded };
  for (const d of chain) {
    expanded[d] = true;
    if (!useStore.getState().dirs[d]) await useStore.getState().refreshDir(d);
  }
  useStore.setState({ expanded });
  return true;
}

export default function Sidebar() {
  const root = useStore((s) => s.root);
  const dirs = useStore((s) => s.dirs);
  const expanded = useStore((s) => s.expanded);
  const active = useStore((s) => s.active);
  const gitStatus = useStore((s) => s.gitStatus);
  const { toggleDir, openFile, refreshDir, notify } = useStore.getState();

  const [edit, setEdit] = useState<Edit | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuIdx, setMenuIdx] = useState(-1);
  const [sel, setSel] = useState<Set<string>>(() => new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [clip, setClip] = useState(clipboard);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [autoscroll, setAutoscroll] = useState(() => readBool(LS_AUTOSCROLL, false));
  const [foldersFirst, setFoldersFirst] = useState(() => readBool(LS_FOLDERS_FIRST, true));
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(600);
  const box = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);

  // flatten the expanded tree into rows; recomputed only when listing/expansion changes
  const rows = useMemo(() => {
    const out: Row[] = [];
    if (!root) return out;
    const walk = (dir: string, depth: number) => {
      if (edit && !edit.rename && edit.dir === dir) out.push({ t: "input", dir, depth, kind: edit.kind });
      let list = dirs[dir] ?? [];
      if (!foldersFirst) list = [...list].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      for (const e of list) {
        if (edit?.rename?.path === e.path) out.push({ t: "input", dir, depth, kind: e.isDir ? "dir" : "file", rename: e });
        else out.push({ t: "entry", e, depth });
        if (e.isDir && expanded[e.path]) walk(e.path, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }, [root, dirs, expanded, edit, foldersFirst]);

  /** visible entries in display order + their row index */
  const { visible, indexOf, byPath } = useMemo(() => {
    const visible: Entry[] = [];
    const indexOf = new Map<string, number>();
    const byPath = new Map<string, Entry>();
    rows.forEach((r, i) => {
      if (r.t !== "entry") return;
      visible.push(r.e);
      indexOf.set(r.e.path, i);
      byPath.set(r.e.path, r.e);
    });
    return { visible, indexOf, byPath };
  }, [rows]);
  const rowsRef = useRef({ visible, byPath });
  rowsRef.current = { visible, byPath };

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [root]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("blur", close); };
  }, [menu]);

  // forget selection that no longer exists (deleted / moved / collapsed away)
  useEffect(() => {
    setSel((s) => {
      const keep = [...s].filter((p) => byPath.has(p));
      return keep.length === s.size ? s : new Set(keep);
    });
    if (focus && !byPath.has(focus)) setFocus(null);
  }, [byPath, focus]);

  const scrollIntoView = useCallback((path: string, center = false) => {
    const el = box.current;
    const i = indexOf.get(path);
    if (!el || i === undefined) return;
    const top = i * ROW, bottom = top + ROW;
    if (center && (top < el.scrollTop || bottom > el.scrollTop + el.clientHeight)) el.scrollTop = top - el.clientHeight / 2;
    else if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  }, [indexOf]);

  // scroll the cursor row into view whenever it moves (after the rows for it exist)
  const pendingScroll = useRef<{ path: string; center: boolean } | null>(null);
  useLayoutEffect(() => {
    const p = pendingScroll.current;
    if (p && indexOf.has(p.path)) {
      scrollIntoView(p.path, p.center);
      pendingScroll.current = null;
    }
  }, [indexOf, focus, scrollIntoView]);

  const select = useCallback((paths: string[], cursor?: string, center = false) => {
    setSel(new Set(paths));
    const c = cursor ?? paths[paths.length - 1] ?? null;
    setFocus(c);
    setAnchor(c);
    if (c) pendingScroll.current = { path: c, center };
  }, []);

  /** Locate a file in the tree (⌥F1 / toolbar / autoscroll from source). */
  const locate = useCallback(async (path: string, takeFocus: boolean) => {
    if (!(await expandTo(path))) return;
    select([path], path, true);
    if (takeFocus) box.current?.focus();
  }, [select]);

  useEffect(() => {
    const on = () => { const a = useStore.getState().active; if (a) locate(a, true); };
    window.addEventListener("lumora:locate-file", on);
    return () => window.removeEventListener("lumora:locate-file", on);
  }, [locate]);

  useEffect(() => {
    if (autoscroll && active) locate(active, false);
  }, [autoscroll, active, locate]);

  const first = Math.max(0, Math.floor(scroll / ROW) - 8);
  const last = Math.min(rows.length, Math.ceil((scroll + height) / ROW) + 8);

  // ---------- actions ----------
  /** selection the actions apply to: the selected rows, else the cursor row */
  const targets = () => (sel.size ? [...sel] : focus ? [focus] : []);
  /** folder a "new"/"paste" goes into: the focused folder itself, or the focused file's folder */
  const targetDir = (path: string | null = focus) => {
    const e = path ? byPath.get(path) : undefined;
    return e ? (e.isDir ? e.path : dirname(e.path)) : root!;
  };

  const startCreate = (dir: string, kind: Kind) => {
    if (dir !== root && !useStore.getState().expanded[dir]) toggleDir(dir);
    setEdit({ dir, kind });
  };
  const startRename = (path: string | null = focus) => {
    const e = path ? byPath.get(path) : undefined;
    if (e) setEdit({ dir: dirname(e.path), kind: e.isDir ? "dir" : "file", rename: e });
  };

  const commit = async (name: string) => {
    const e = edit;
    setEdit(null);
    box.current?.focus();
    name = name.trim();
    if (!e || !name) return;
    if (name.includes("/")) { notify("Names cannot contain “/”"); return; }
    try {
      if (e.rename) {
        if (name === e.rename.name) return;
        const from = e.rename.path;
        const to = `${dirname(from)}/${name}`;
        await ipc.rename(from, to);
        for (const t of useStore.getState().tabs) if (t.path === from || t.path.startsWith(from + "/")) renameDoc(t.path, to + t.path.slice(from.length));
        useStore.getState().renamed(from, to);
        await refreshDir(dirname(from));
        select([to]);
      } else if (e.kind === "dir") {
        await ipc.createDir(`${e.dir}/${name}`);
        await refreshDir(e.dir);
        select([`${e.dir}/${name}`]);
      } else {
        let file = name;
        if (e.kind === "draw" && !/\.excalidraw$/.test(file)) file += ".excalidraw";
        if (e.kind === "file" && !/\.[a-z0-9]+$/i.test(file)) file += ".md";
        const p = `${e.dir}/${file}`;
        await ipc.createFile(p);
        if (e.kind === "draw") await ipc.writeText(p, JSON.stringify({ type: "excalidraw", version: 2, source: "lumora", elements: [], appState: {}, files: {} }));
        await refreshDir(e.dir);
        select([p]);
        openFile(p);
      }
    } catch (err) {
      notify(String(err));
    }
  };

  const remove = async (paths = targets()) => {
    paths = topLevel(paths);
    if (!paths.length) return;
    const one = paths.length === 1 ? byPath.get(paths[0]) : undefined;
    const ok = await confirmDanger(
      one ? `Move “${one.name}” to the Trash?` : `Move ${paths.length} items to the Trash?`,
      one && !one.isDir ? "You can restore it from the Trash in Finder." : "Folders are moved with everything in them. You can restore them from the Trash in Finder.",
      "Move to Trash",
    );
    box.current?.focus();
    if (!ok) return;
    // keep the cursor near where it was
    const idx = visible.findIndex((e) => e.path === (focus ?? paths[0]));
    const next = visible.slice(idx + 1).find((e) => !paths.some((p) => e.path === p || e.path.startsWith(p + "/")))
      ?? visible.slice(0, Math.max(0, idx)).reverse().find((e) => !paths.some((p) => e.path === p || e.path.startsWith(p + "/")));
    await trashMany(paths);
    if (next) select([next.path]); else select([]);
  };

  const setClipboard = (paths: string[], cut: boolean) => {
    clipboard = paths.length ? { paths: topLevel(paths), cut } : null;
    setClip(clipboard);
    if (paths.length) notify(`${cut ? "Cut" : "Copied"} ${paths.length === 1 ? `“${basename(paths[0])}”` : `${paths.length} items`}`);
  };

  const paste = async (dir = targetDir()) => {
    const c = clipboard;
    if (!c) return;
    const out = c.cut ? await moveInto(c.paths, dir) : await copyInto(c.paths, dir);
    if (c.cut) { clipboard = null; setClip(null); }
    if (out.length) { await expandTo(out[0]); select(out); }
  };

  const transferTo = async (copy: boolean, paths = targets()) => {
    if (!paths.length) return;
    const dir = await openDialog({ directory: true, title: copy ? "Copy to folder" : "Move to folder", defaultPath: targetDir(paths[0]) });
    box.current?.focus();
    if (typeof dir !== "string") return;
    const out = copy ? await copyInto(paths, dir) : await moveInto(paths, dir);
    if (out.length && root && out[0].startsWith(root + "/")) { await expandTo(out[0]); select(out); }
  };

  const dup = async (paths = targets()) => {
    const out = await duplicate(paths);
    if (out.length) select(out);
  };

  const copyPaths = (relative: boolean, paths = targets()) => {
    if (!paths.length) return;
    const text = paths.map((p) => (relative && root && p.startsWith(root + "/") ? p.slice(root.length + 1) : p)).join("\n");
    navigator.clipboard.writeText(text);
    notify(`Copied ${relative ? "relative " : ""}path${paths.length > 1 ? "s" : ""}`);
  };

  const collapseAll = () => {
    if (!root) return;
    useStore.setState({ expanded: { [root]: true } });
    if (focus && dirname(focus) !== root) {
      const top = root + "/" + focus.slice(root.length + 1).split("/")[0];
      select([top]);
    }
  };

  // ---------- menus ----------
  const newItems = (dir: string): Item[] => [
    { label: "Note", hint: ".md", run: () => startCreate(dir, "file") },
    { label: "Drawing", hint: ".excalidraw", run: () => startCreate(dir, "draw") },
    { label: "File…", hint: "any name", run: () => startCreate(dir, "any") },
    { label: "Folder", run: () => startCreate(dir, "dir") },
  ];

  const openMenu = (x: number, y: number, items: Item[], title?: string, keyboard = false) => {
    setMenu({ x: Math.min(x, window.innerWidth - 240), y: Math.min(y, window.innerHeight - items.length * 28 - 20), items, title });
    setMenuIdx(keyboard ? items.findIndex((i) => i !== "sep") : -1);
  };

  const contextItems = (e: Entry | null): Item[] => {
    const dir = targetDir(e?.path ?? null);
    const many = sel.size > 1;
    const items: Item[] = [
      ...newItems(dir).map((i) => (i === "sep" ? i : { ...i, label: "New " + i.label.toLowerCase() })),
    ];
    if (e) {
      items.push("sep",
        { label: "Cut", hint: "⌘X", run: () => setClipboard(targets(), true) },
        { label: "Copy", hint: "⌘C", run: () => setClipboard(targets(), false) });
    }
    items.push({ label: "Paste", hint: "⌘V", run: () => paste(dir), off: !clip });
    if (e) {
      items.push(
        { label: "Duplicate", hint: "⌘D", run: () => dup() },
        "sep",
        { label: many ? "Copy paths" : "Copy path", hint: "⌘⇧C", run: () => copyPaths(false) },
        { label: many ? "Copy relative paths" : "Copy relative path", hint: "⌥⌘⇧C", run: () => copyPaths(true) },
        "sep",
        { label: "Rename…", hint: "⇧F6", run: () => startRename(e.path), off: many },
        { label: "Copy to…", hint: "F5", run: () => transferTo(true) },
        { label: "Move to…", hint: "F6", run: () => transferTo(false) },
        { label: "Reveal in Finder", run: () => ipc.reveal(e.path) },
        "sep",
        { label: "Move to Trash", hint: "⌘⌫", danger: true, run: () => remove() },
      );
    } else {
      items.push("sep", { label: "Collapse all", hint: "⌘−", run: collapseAll });
    }
    return items;
  };

  const runMenuItem = (it: Item) => {
    if (it === "sep" || it.off) return;
    setMenu(null);
    it.run();
  };

  // ---------- speed search ----------
  const matches = useCallback((q: string) => {
    const lq = q.toLowerCase();
    return visible.filter((e) => e.name.toLowerCase().includes(lq));
  }, [visible]);
  const searchHits = useMemo(() => (search ? matches(search) : []), [search, matches]);

  const jumpToMatch = (q: string, dir: 1 | -1 | 0) => {
    const hits = matches(q);
    if (!hits.length) return;
    const cur = focus ? visible.findIndex((e) => e.path === focus) : -1;
    let pick: Entry | undefined;
    if (dir === 0) pick = hits.find((h) => visible.indexOf(h) >= cur) ?? hits[0];
    else if (dir === 1) pick = hits.find((h) => visible.indexOf(h) > cur) ?? hits[0];
    else pick = [...hits].reverse().find((h) => visible.indexOf(h) < cur) ?? hits[hits.length - 1];
    if (pick) select([pick.path]);
  };

  // ---------- keyboard ----------
  const moveCursor = (to: number, extend: boolean) => {
    if (!visible.length) return;
    const i = Math.max(0, Math.min(visible.length - 1, to));
    const p = visible[i].path;
    if (extend && anchor && indexOf.has(anchor)) {
      const a = visible.findIndex((e) => e.path === anchor);
      const [lo, hi] = a < i ? [a, i] : [i, a];
      setSel(new Set(visible.slice(lo, hi + 1).map((e) => e.path)));
      setFocus(p);
    } else {
      setSel(new Set([p]));
      setFocus(p);
      setAnchor(p);
    }
    pendingScroll.current = { path: p, center: false };
  };

  const activate = (e: Entry) => (e.isDir ? toggleDir(e.path) : openFile(e.path));

  const onKeyDown = (ev: React.KeyboardEvent) => {
    if ((ev.target as HTMLElement).tagName === "INPUT") return; // inline rename/create owns its keys
    const mod = ev.metaKey || ev.ctrlKey;
    const handled = () => { ev.preventDefault(); ev.stopPropagation(); };

    // open menu: arrow keys / Enter / Esc drive it
    if (menu) {
      const n = menu.items.length;
      const step = (d: number) => {
        let i = menuIdx;
        for (let k = 0; k < n; k++) {
          i = (i + d + n) % n;
          const it = menu.items[i];
          if (it !== "sep" && !it.off) break;
        }
        setMenuIdx(i);
      };
      if (ev.key === "ArrowDown") { handled(); step(1); return; }
      if (ev.key === "ArrowUp") { handled(); step(-1); return; }
      if (ev.key === "Enter") { handled(); const it = menu.items[menuIdx]; if (it) runMenuItem(it); return; }
      if (ev.key === "Escape") { handled(); setMenu(null); return; }
      setMenu(null);
    }

    const cur = focus ? visible.findIndex((e) => e.path === focus) : -1;
    const focused = cur >= 0 ? visible[cur] : undefined;
    const page = Math.max(1, Math.floor((box.current?.clientHeight ?? 300) / ROW) - 1);

    // speed search: typing filters + jumps, ↑/↓ cycle through matches
    if (search) {
      if (ev.key === "Escape") { handled(); setSearch(""); return; }
      if (ev.key === "Backspace" && !mod) { handled(); const q = search.slice(0, -1); setSearch(q); if (q) jumpToMatch(q, 0); return; }
      if (ev.key === "ArrowDown" && !ev.shiftKey) { handled(); jumpToMatch(search, 1); return; }
      if (ev.key === "ArrowUp" && !ev.shiftKey) { handled(); jumpToMatch(search, -1); return; }
      if (ev.key === "Enter") { handled(); setSearch(""); if (focused) activate(focused); return; }
    }
    if (ev.key.length === 1 && !mod && !ev.altKey && (search || ev.key !== " ")) {
      handled();
      const q = search + ev.key;
      setSearch(q);
      jumpToMatch(q, 0);
      return;
    }
    if (ev.key !== "Shift" && ev.key !== "Meta" && ev.key !== "Alt" && ev.key !== "Control" && search) setSearch("");

    const code = ev.code;
    switch (true) {
      case ev.key === "ArrowDown" && !mod: handled(); moveCursor(cur + 1, ev.shiftKey); return;
      case ev.key === "ArrowUp" && !mod: handled(); moveCursor(cur < 0 ? 0 : cur - 1, ev.shiftKey); return;
      case ev.key === "PageDown": handled(); moveCursor(cur + page, ev.shiftKey); return;
      case ev.key === "PageUp": handled(); moveCursor(cur - page, ev.shiftKey); return;
      case ev.key === "Home" || (ev.key === "ArrowUp" && ev.metaKey && ev.altKey): handled(); moveCursor(0, ev.shiftKey); return;
      case ev.key === "End": handled(); moveCursor(visible.length - 1, ev.shiftKey); return;
      case ev.key === "ArrowRight" && !mod: {
        handled();
        if (!focused) { moveCursor(0, false); return; }
        if (focused.isDir && !expanded[focused.path]) toggleDir(focused.path);
        else if (focused.isDir) { const c = visible[cur + 1]; if (c && dirname(c.path) === focused.path) moveCursor(cur + 1, false); }
        return;
      }
      case ev.key === "ArrowLeft" && !mod: {
        handled();
        if (!focused) return;
        if (focused.isDir && expanded[focused.path]) toggleDir(focused.path);
        else if (dirname(focused.path) !== root) select([dirname(focused.path)]);
        return;
      }
      case ev.key === "Enter" || ev.key === "F4" || (ev.key === "ArrowDown" && ev.metaKey): {
        handled();
        const list = targets().map((p) => byPath.get(p)).filter(Boolean) as Entry[];
        if (list.length > 1) list.filter((e) => !e.isDir).forEach((e) => openFile(e.path));
        else if (focused) activate(focused);
        return;
      }
      case ev.key === "Escape": handled(); if (sel.size > 1 && focus) select([focus]); else if (clip?.cut) { clipboard = null; setClip(null); } return;
      case mod && code === "KeyA" && !ev.shiftKey: handled(); setSel(new Set(visible.map((e) => e.path))); return;
      case (ev.key === "F6" && ev.shiftKey) || ev.key === "F2": handled(); startRename(); return;
      case ev.key === "F6": handled(); transferTo(false); return;
      case ev.key === "F5": handled(); transferTo(true); return;
      case (mod && ev.key === "Backspace") || ev.key === "Delete": handled(); remove(); return;
      case mod && ev.shiftKey && code === "KeyC": handled(); copyPaths(ev.altKey); return;
      case mod && code === "KeyC": handled(); setClipboard(targets(), false); return;
      case mod && code === "KeyX": handled(); setClipboard(targets(), true); return;
      case mod && code === "KeyV": handled(); paste(); return;
      case mod && code === "KeyD": handled(); dup(); return;
      case mod && code === "KeyN" && !ev.shiftKey: {
        handled();
        const i = focus ? indexOf.get(focus) : undefined;
        const r = box.current!.getBoundingClientRect();
        const y = i === undefined ? r.top + 8 : r.top + i * ROW - box.current!.scrollTop + ROW;
        openMenu(r.left + 24, y, newItems(targetDir()), "New", true);
        return;
      }
      case mod && (ev.key === "-" || code === "Minus"): handled(); collapseAll(); return;
      case mod && (ev.key === "=" || ev.key === "+" || code === "Equal"): {
        handled();
        if (focused?.isDir && !expanded[focused.path]) toggleDir(focused.path);
        return;
      }
    }
  };

  // ---------- mouse ----------
  const onRowClick = (ev: React.MouseEvent, e: Entry) => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    box.current?.focus();
    if (ev.metaKey || ev.ctrlKey) {
      const next = new Set(sel);
      if (next.has(e.path)) next.delete(e.path); else next.add(e.path);
      setSel(next);
      setFocus(e.path);
      setAnchor(e.path);
      return;
    }
    if (ev.shiftKey && anchor && indexOf.has(anchor)) {
      const a = visible.findIndex((x) => x.path === anchor);
      const b = visible.findIndex((x) => x.path === e.path);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setSel(new Set(visible.slice(lo, hi + 1).map((x) => x.path)));
      setFocus(e.path);
      return;
    }
    select([e.path]);
    activate(e);
  };

  /** Pointer-driven drag (Tauri's native file-drop handler swallows HTML5 drag & drop). */
  const onRowMouseDown = (ev: React.MouseEvent, e: Entry) => {
    if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
    const sx = ev.clientX, sy = ev.clientY;
    const paths = sel.has(e.path) ? [...sel] : [e.path];
    let started = false;
    let hoverDir: string | null = null;
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;

    const targetAt = (x: number, y: number): string | null => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      if (!el || !box.current?.contains(el)) return null;
      const rowEl = el.closest<HTMLElement>("[data-path]");
      const r = useStore.getState().root;
      if (!rowEl) return r;
      const hit = rowsRef.current.byPath.get(rowEl.dataset.path!);
      if (!hit) return r;
      return hit.isDir ? hit.path : dirname(hit.path);
    };
    const valid = (dir: string | null, copy: boolean) =>
      !!dir && paths.every((p) => dir !== p && !dir.startsWith(p + "/") && (copy || dirname(p) !== dir));

    const move = (m: MouseEvent) => {
      if (!started && Math.hypot(m.clientX - sx, m.clientY - sy) < 5) return;
      started = true;
      const t = targetAt(m.clientX, m.clientY);
      const copy = m.altKey;
      setDrag({ paths, x: m.clientX, y: m.clientY, target: valid(t, copy) ? t : null, copy });
      // hovering a collapsed folder opens it, like JetBrains / Finder
      if (t !== hoverDir) {
        hoverDir = t;
        clearTimeout(hoverTimer);
        if (t && !useStore.getState().expanded[t]) hoverTimer = setTimeout(() => toggleDir(t), 700);
      }
    };
    const up = async (m: MouseEvent) => {
      cleanup();
      if (!started) return;
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      const t = targetAt(m.clientX, m.clientY);
      const copy = m.altKey;
      setDrag(null);
      if (!valid(t, copy)) return;
      const out = copy ? await copyInto(paths, t!) : await moveInto(paths, t!);
      if (out.length) { await expandTo(out[0]); select(out); }
    };
    const key = (k: KeyboardEvent) => { if (k.key === "Escape") { cleanup(); setDrag(null); } };
    const cleanup = () => {
      clearTimeout(hoverTimer);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("keydown", key, true);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    window.addEventListener("keydown", key, true);
  };

  if (!root) {
    return (
      <div className="sidebar">
        <div className="side-head" data-tauri-drag-region="" />
        <div className="empty" style={{ padding: 20 }}>
          <div>
            <p>No folder open</p>
            <button className="btn primary" onClick={pickFolder}>Open Folder…</button>
            <p style={{ fontSize: 12, color: "var(--muted)" }}>or drop a folder / file onto the window</p>
          </div>
        </div>
      </div>
    );
  }

  const cutSet = clip?.cut ? new Set(clip.paths) : null;
  const isCut = (p: string) => !!cutSet && (cutSet.has(p) || [...cutSet].some((c) => p.startsWith(c + "/")));
  const hitSet = new Set(searchHits.map((h) => h.path));

  const optionsMenu = (ev: React.MouseEvent) => {
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(r.left, r.bottom + 4, [
      { label: (autoscroll ? "✓ " : "   ") + "Autoscroll from source", run: () => { setAutoscroll(!autoscroll); writeBool(LS_AUTOSCROLL, !autoscroll); } },
      { label: (foldersFirst ? "✓ " : "   ") + "Folders always on top", run: () => { setFoldersFirst(!foldersFirst); writeBool(LS_FOLDERS_FIRST, !foldersFirst); } },
      "sep",
      { label: "Refresh", run: () => Object.keys(useStore.getState().dirs).forEach((d) => refreshDir(d)) },
    ], "Options");
  };

  return (
    <div className="sidebar">
      <div className="side-head" data-tauri-drag-region="">
        <button className="icon-btn" title="New note (⌘N)" onClick={() => startCreate(root, "file")}><I.plus /></button>
        <button className="icon-btn" title="New drawing" onClick={() => startCreate(root, "draw")}><I.draw /></button>
        <button className="icon-btn" title="New folder" onClick={() => startCreate(root, "dir")}><I.newFolder /></button>
        <button className="icon-btn" title="Open folder (⌘⇧O)" onClick={pickFolder}><I.open /></button>
      </div>
      <div className="side-title" data-tauri-drag-region="" title={root}>
        <span>{basename(root)}</span>
        <button className="icon-btn sm" title="Select opened file (⌥F1)" disabled={!active} onClick={() => active && locate(active, true)}><I.target /></button>
        <button className="icon-btn sm" title="Collapse all (⌘−)" onClick={collapseAll}><I.collapse /></button>
        <button className="icon-btn sm" title="Options" onMouseDown={(e) => e.stopPropagation()} onClick={optionsMenu}><I.more /></button>
      </div>
      <div className="tree-wrap">
        {search && (
          <div className={"tree-search" + (searchHits.length ? "" : " miss")}>
            <I.search className="ficon" />
            <span>{search}</span>
            <em>{searchHits.length ? `${searchHits.length} match${searchHits.length > 1 ? "es" : ""}` : "no match"}</em>
          </div>
        )}
        <div
          className={"tree" + (drag?.target === root ? " drop-root" : "")}
          ref={box}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setSearch(""); }}
          onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
          onMouseDown={(e) => { if (e.target === e.currentTarget) { select([]); } }}
          onContextMenu={(e) => { e.preventDefault(); box.current?.focus(); select([]); openMenu(e.clientX, e.clientY, contextItems(null)); }}
        >
          <div style={{ height: rows.length * ROW, position: "relative" }} onMouseDown={(e) => { if (e.target === e.currentTarget) select([]); }}>
            {rows.slice(first, last).map((r, k) => {
              const i = first + k;
              const pad = 8 + r.depth * 14;
              if (r.t === "input") {
                return (
                  <div key={"input" + i} className="row" style={{ top: i * ROW, paddingLeft: pad + 18 }}>
                    <InlineInput
                      initial={r.rename?.name ?? ""}
                      placeholder={r.kind === "dir" ? "folder name" : r.kind === "draw" ? "drawing name" : r.kind === "any" ? "file name with extension" : "note name"}
                      onDone={commit}
                    />
                  </div>
                );
              }
              const e = r.e;
              const st = gitStatus[e.path];
              const cls = ["row"];
              if (sel.has(e.path)) cls.push("sel");
              if (focus === e.path) cls.push("focus");
              if (active === e.path) cls.push("active");
              if (isCut(e.path)) cls.push("cut");
              if (drag?.target === e.path) cls.push("drop");
              if (search && !hitSet.has(e.path)) cls.push("dim");
              return (
                <div
                  key={e.path}
                  data-path={e.path}
                  className={cls.join(" ")}
                  style={{ top: i * ROW, paddingLeft: pad }}
                  onMouseDown={(ev) => onRowMouseDown(ev, e)}
                  onClick={(ev) => onRowClick(ev, e)}
                  onContextMenu={(ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    box.current?.focus();
                    if (!sel.has(e.path)) select([e.path]);
                    else setFocus(e.path);
                    openMenu(ev.clientX, ev.clientY, contextItems(e));
                  }}
                  title={e.path}
                >
                  <span
                    className={"chev" + (expanded[e.path] ? " open" : "")}
                    onClick={(ev) => { if (e.isDir) { ev.stopPropagation(); toggleDir(e.path); } }}
                  >
                    {e.isDir && <I.chevron className="ficon" />}
                  </span>
                  {e.isDir ? (
                    <span style={{ color: "var(--accent)", display: "inline-flex" }}>
                      {expanded[e.path] ? <I.folderOpen className="ficon" /> : <I.folder className="ficon" />}
                    </span>
                  ) : <FileIcon path={e.path} />}
                  <span className="name">{search ? <Highlight text={e.name} q={search} /> : e.name}</span>
                  {st && <span className={"gs gs-" + st}>{st}</span>}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {drag && (
        <div className={"drag-ghost" + (drag.target ? "" : " no")} style={{ left: drag.x + 12, top: drag.y + 10 }}>
          {drag.copy ? "Copy " : "Move "}
          {drag.paths.length === 1 ? `“${basename(drag.paths[0])}”` : `${drag.paths.length} items`}
          {drag.target ? ` → ${drag.target === root ? basename(root) : basename(drag.target)}` : ""}
        </div>
      )}
      {menu && (
        <div className="palette tree-menu" style={{ position: "fixed", left: menu.x, top: menu.y, zIndex: 60 }} onMouseDown={(e) => e.stopPropagation()}>
          {menu.title && <div className="tree-menu-title">{menu.title}</div>}
          <ul>
            {menu.items.map((it, i) =>
              it === "sep" ? <li key={i} className="menu-sep" /> : (
                <li
                  key={i}
                  className={"menu-item" + (i === menuIdx ? " sel" : "") + (it.off ? " off" : "")}
                  style={it.danger ? { color: "var(--red)" } : undefined}
                  onMouseEnter={() => setMenuIdx(i)}
                  onClick={() => runMenuItem(it)}
                >
                  <span>{it.label}</span>
                  {it.hint && <kbd>{it.hint}</kbd>}
                </li>
              ),
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

function Highlight({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return <>{text}</>;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

function InlineInput({ initial, placeholder, onDone }: { initial: string; placeholder: string; onDone: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    const dot = initial.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  const finish = (v: string) => { if (!done.current) { done.current = true; onDone(v); } };
  return (
    <input
      ref={ref}
      defaultValue={initial}
      placeholder={placeholder}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(e.currentTarget.value);
        if (e.key === "Escape") finish("");
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}
