import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { confirmDanger } from "../lib/confirm";
import { useStore, refreshGitStatus } from "../store";
import { ipc, basename, dirname, type Entry } from "../lib/ipc";
import { renameDoc } from "../lib/docs";
import { I, FileIcon } from "./icons";

const ROW = 26;

type Row =
  | { t: "entry"; e: Entry; depth: number }
  | { t: "input"; dir: string; depth: number; kind: "file" | "dir" | "draw"; rename?: Entry };

interface Edit { dir: string; kind: "file" | "dir" | "draw"; rename?: Entry }
interface Menu { x: number; y: number; e: Entry | null }

export async function pickFolder() {
  const dir = await openDialog({ directory: true, title: "Open folder" });
  if (typeof dir === "string") useStore.getState().openFolder(dir);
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
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(600);
  const box = useRef<HTMLDivElement>(null);

  // flatten expanded tree into rows; recomputed only when listing/expansion changes
  const rows = useMemo(() => {
    const out: Row[] = [];
    if (!root) return out;
    const walk = (dir: string, depth: number) => {
      if (edit && !edit.rename && edit.dir === dir) out.push({ t: "input", dir, depth, kind: edit.kind });
      for (const e of dirs[dir] ?? []) {
        if (edit?.rename?.path === e.path) out.push({ t: "input", dir, depth, kind: e.isDir ? "dir" : "file", rename: e });
        else out.push({ t: "entry", e, depth });
        if (e.isDir && expanded[e.path]) walk(e.path, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }, [root, dirs, expanded, edit]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("blur", close); };
  }, [menu]);

  const first = Math.max(0, Math.floor(scroll / ROW) - 8);
  const last = Math.min(rows.length, Math.ceil((scroll + height) / ROW) + 8);

  const startCreate = (dir: string, kind: Edit["kind"]) => {
    if (!expanded[dir] && dir !== root) toggleDir(dir);
    setEdit({ dir, kind });
  };

  const commit = async (name: string) => {
    const e = edit;
    setEdit(null);
    name = name.trim();
    if (!e || !name) return;
    try {
      if (e.rename) {
        if (name === e.rename.name) return;
        const to = `${dirname(e.rename.path)}/${name}`;
        await ipc.rename(e.rename.path, to);
        renameDoc(e.rename.path, to);
        useStore.getState().renamed(e.rename.path, to);
      } else if (e.kind === "dir") {
        await ipc.createDir(`${e.dir}/${name}`);
      } else {
        let file = name;
        if (e.kind === "draw" && !/\.excalidraw$/.test(file)) file += ".excalidraw";
        if (e.kind === "file" && !/\.[a-z0-9]+$/i.test(file)) file += ".md";
        const p = `${e.dir}/${file}`;
        await ipc.createFile(p);
        if (e.kind === "draw") await ipc.writeText(p, JSON.stringify({ type: "excalidraw", version: 2, source: "lumora", elements: [], appState: {}, files: {} }));
        openFile(p);
      }
      await refreshDir(e.rename ? dirname(e.rename.path) : e.dir);
    } catch (err) {
      notify(String(err));
    }
  };

  const trash = async (e: Entry) => {
    if (!(await confirmDanger(`Move “${e.name}” to the Trash?`, e.isDir ? "The folder and everything in it will be moved to the Trash." : "You can restore it from the Trash in Finder.", "Move to Trash"))) return;
    try {
      await ipc.trash(e.path);
      const st = useStore.getState();
      for (const t of st.tabs) if (t.path === e.path || t.path.startsWith(e.path + "/")) st.closeTab(t.path);
      await refreshDir(dirname(e.path));
      refreshGitStatus();
    } catch (err) {
      notify(String(err));
    }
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

  const menuTarget = menu?.e ?? null;
  const menuDir = menuTarget ? (menuTarget.isDir ? menuTarget.path : dirname(menuTarget.path)) : root;

  return (
    <div className="sidebar">
      <div className="side-head" data-tauri-drag-region="">
        <button className="icon-btn" title="New note (⌘N)" onClick={() => startCreate(root, "file")}><I.plus /></button>
        <button className="icon-btn" title="New drawing" onClick={() => startCreate(root, "draw")}><I.draw /></button>
        <button className="icon-btn" title="New folder" onClick={() => startCreate(root, "dir")}><I.newFolder /></button>
        <button className="icon-btn" title="Open folder (⌘⇧O)" onClick={pickFolder}><I.open /></button>
      </div>
      <div className="side-title" data-tauri-drag-region="" title={root}><span>{basename(root)}</span></div>
      <div
        className="tree"
        ref={box}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, e: null }); }}
      >
        <div style={{ height: rows.length * ROW, position: "relative" }}>
          {rows.slice(first, last).map((r, k) => {
            const i = first + k;
            const pad = 8 + r.depth * 14;
            if (r.t === "input") {
              return (
                <div key={"input" + i} className="row" style={{ top: i * ROW, paddingLeft: pad + 18 }}>
                  <InlineInput
                    initial={r.rename?.name ?? ""}
                    placeholder={r.kind === "dir" ? "folder name" : r.kind === "draw" ? "drawing name" : "note name"}
                    onDone={commit}
                  />
                </div>
              );
            }
            const e = r.e;
            const st = gitStatus[e.path];
            return (
              <div
                key={e.path}
                className={"row" + (active === e.path ? " active" : "")}
                style={{ top: i * ROW, paddingLeft: pad }}
                onClick={() => (e.isDir ? toggleDir(e.path) : openFile(e.path))}
                onContextMenu={(ev) => { ev.preventDefault(); ev.stopPropagation(); setMenu({ x: ev.clientX, y: ev.clientY, e }); }}
                title={e.path}
              >
                <span className={"chev" + (expanded[e.path] ? " open" : "")}>{e.isDir && <I.chevron className="ficon" />}</span>
                {e.isDir ? (
                  <span style={{ color: "var(--accent)", display: "inline-flex" }}>
                    {expanded[e.path] ? <I.folderOpen className="ficon" /> : <I.folder className="ficon" />}
                  </span>
                ) : <FileIcon path={e.path} />}
                <span className="name">{e.name}</span>
                {st && <span className={"gs gs-" + st}>{st}</span>}
              </div>
            );
          })}
        </div>
      </div>
      {menu && (
        <div className="palette" style={{ position: "fixed", left: menu.x, top: menu.y, width: 200, zIndex: 60 }} onMouseDown={(e) => e.stopPropagation()}>
          <ul onClick={() => setMenu(null)}>
            <MenuItem label="New note" onClick={() => startCreate(menuDir, "file")} />
            <MenuItem label="New drawing" onClick={() => startCreate(menuDir, "draw")} />
            <MenuItem label="New folder" onClick={() => startCreate(menuDir, "dir")} />
            {menuTarget && <>
              <MenuItem label="Rename" onClick={() => setEdit({ dir: dirname(menuTarget.path), kind: "file", rename: menuTarget })} />
              <MenuItem label="Reveal in Finder" onClick={() => ipc.reveal(menuTarget.path)} />
              <MenuItem label="Copy path" onClick={() => navigator.clipboard.writeText(menuTarget.path)} />
              <MenuItem label="Move to Trash" danger onClick={() => trash(menuTarget)} />
            </>}
          </ul>
        </div>
      )}
    </div>
  );
}

function MenuItem({ label, onClick, danger }: { label: string; onClick: () => void; danger?: boolean }) {
  return (
    <li className="menu-item" style={danger ? { color: "var(--red)" } : undefined} onClick={onClick}>{label}</li>
  );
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
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(e.currentTarget.value);
        if (e.key === "Escape") finish("");
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}
