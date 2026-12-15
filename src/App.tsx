import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { comboFromEvent, prettyCombo } from "./lib/shortcuts";
import { stepZoom, requestZoom } from "./lib/zoom";
import { useStore, refreshGitStatus } from "./store";
import { ipc, basename, dirname, isExternal, resolvePath, kindOf } from "./lib/ipc";
import { dropDoc, diskChanged, loadDoc } from "./lib/docs";
import { isObsidianExcalidraw } from "./lib/obsidianDetect";
import Sidebar, { pickFolder } from "./components/Sidebar";
import TabBar from "./components/TabBar";
import { invalidateQuickOpen } from "./lib/fileIndex";
import { dropEditorState } from "./editor/states";
import { dropSheet } from "./lib/sheetCache";
import { requestCloseTab, requestQuit } from "./lib/closeFlow";
import { listen as listenEvt } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import Confirm from "./components/Confirm";

// Every heavy view is its own chunk: startup only parses the shell.
const TextEditor = lazy(() => import("./views/TextEditor"));
const ReadingView = lazy(() => import("./views/ReadingView"));
const HtmlView = lazy(() => import("./views/HtmlView"));
const PdfView = lazy(() => import("./views/PdfView"));
const ExcalidrawView = lazy(() => import("./views/ExcalidrawView"));
const ImageView = lazy(() => import("./views/ImageView"));
const SheetView = lazy(() => import("./views/SheetView"));
const GitPanel = lazy(() => import("./views/GitPanel"));
const QuickOpen = lazy(() => import("./components/QuickOpen"));
const Settings = lazy(() => import("./components/Settings"));

function ActiveView() {
  const active = useStore((s) => s.active);
  const tab = useStore((s) => s.tabs.find((t) => t.path === s.active));
  const mdMode = useStore((s) => s.mdMode);
  if (!active || !tab) return <Welcome />;
  const v = (() => {
    switch (tab.kind) {
      case "markdown":
        return <MarkdownOrDrawing key={active} path={active} mode={mdMode} />;
      case "html": return <HtmlView key={active} path={active} />;
      case "pdf": return <PdfView key={active} path={active} />;
      case "excalidraw": return <ExcalidrawView key={active} path={active} />;
      case "image": return <ImageView key={active} path={active} />;
      case "sheet": return <SheetView key={active} path={active} />;
      default: return <TextEditor key={active} path={active} mode="code" />;
    }
  })();
  return <Suspense fallback={<div className="loading" />}>{v}</Suspense>;
}

/** A .md note written by Obsidian's Excalidraw plugin opens as a drawing (Source mode shows the raw note). */
function MarkdownOrDrawing({ path, mode }: { path: string; mode: "live" | "source" | "read" }) {
  const [drawing, setDrawing] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    loadDoc(path).then((t) => live && setDrawing(isObsidianExcalidraw(t)), () => live && setDrawing(false));
    return () => { live = false; };
  }, [path]);
  if (drawing === null) return null;
  if (drawing && mode !== "source") return <ExcalidrawView path={path} />;
  return mode === "read" ? <ReadingView path={path} /> : <TextEditor path={path} mode={mode} />;
}

function Welcome() {
  const root = useStore((s) => s.root);
  const keys = useStore((s) => s.keys);
  const row = (id: string, label: string) => keys[id] ? <><kbd>{prettyCombo(keys[id])}</kbd><span>{label}</span></> : null;
  return (
    <div className="empty" data-tauri-drag-region="">
      <div>
        <h1>Lumora</h1>
        <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
          <button className="btn primary" onClick={pickFiles}>Open File…</button>
          <button className="btn" onClick={pickFolder}>Open Folder…</button>
        </div>
        <div style={{ marginTop: 10, fontSize: 12, color: "var(--muted)" }}>{root ? "or pick a file from the sidebar · " : ""}or drop files here</div>
        <div className="keys">
          {row("openFile", "Open file")}
          {row("openFolder", "Open folder")}
          {row("quickOpen", "Quick open")}
          {row("newNote", "New note")}
          {row("cycleMode", "Live / Source / Read")}
          {row("toggleGit", "Git history")}
          {row("settings", "Settings & shortcuts")}
        </div>
      </div>
    </div>
  );
}

function StatusBar() {
  const active = useStore((s) => s.active);
  const dirty = useStore((s) => (s.active ? s.dirty[s.active] : false));
  const root = useStore((s) => s.root);
  const mdZoom = useStore((s) => s.mdZoom);
  const kind = useStore((s) => s.tabs.find((t) => t.path === s.active)?.kind);
  const showZoom = mdZoom !== 1 && (kind === "markdown" || kind === "text" || kind === "html");
  return (
    <div className="status">
      <span>{active ? (root && active.startsWith(root) ? active.slice(root.length + 1) : active) : "Ready"}</span>
      <span className="sp" />
      {showZoom && <button className="status-btn" title="Text zoom — click to reset (⌘0)" onClick={() => useStore.getState().setMdZoom(1)}>{Math.round(mdZoom * 100)}%</button>}
      {active && <span>{dirty ? "Saving…" : "Saved"}</span>}
    </div>
  );
}

function Resizer() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const w = localStorage.getItem("lumora:sideW");
    if (w) document.documentElement.style.setProperty("--side-w", w + "px");
  }, []);
  const down = (e: React.MouseEvent) => {
    e.preventDefault();
    ref.current?.classList.add("drag");
    const move = (ev: MouseEvent) => {
      const w = Math.max(180, Math.min(520, ev.clientX));
      document.documentElement.style.setProperty("--side-w", w + "px");
      localStorage.setItem("lumora:sideW", String(w));
    };
    const up = () => {
      ref.current?.classList.remove("drag");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return <div className="resizer" ref={ref} onMouseDown={down} />;
}

export default function App() {
  const sidebar = useStore((s) => s.sidebar);
  const gitPanel = useStore((s) => s.gitPanel);
  const quickOpen = useStore((s) => s.quickOpen);
  const toast = useStore((s) => s.toast);
  const settings = useStore((s) => s.settings);
  const active = useStore((s) => s.active);

  // window title follows the active file
  useEffect(() => {
    getCurrentWindow().setTitle(active ? `${basename(active)} — Lumora` : "Lumora").catch(() => {});
  }, [active]);

  // free buffers/editor states of closed tabs
  useEffect(() =>
    useStore.subscribe((s, prev) => {
      if (s.tabs === prev.tabs) return;
      const open = new Set(s.tabs.map((t) => t.path));
      for (const t of prev.tabs) if (!open.has(t.path)) { dropDoc(t.path); dropEditorState(t.path); dropSheet(t.path); }
    }), []);

  // file-system watcher -> refresh tree, reload clean buffers, refresh git
  useEffect(() => {
    let gitTimer: ReturnType<typeof setTimeout> | undefined;
    const un = listen<{ paths: string[]; git: boolean }>("fs-changed", async ({ payload }) => {
      const st = useStore.getState();
      invalidateQuickOpen();
      const dirsToRefresh = new Set<string>();
      for (const p of payload.paths) {
        const d = dirname(p);
        if (st.dirs[d]) dirsToRefresh.add(d);
        if (st.dirs[p]) dirsToRefresh.add(p);
      }
      if (!payload.paths.length && payload.git && st.root) {
        for (const d of Object.keys(st.dirs)) dirsToRefresh.add(d); // rescan
      }
      dirsToRefresh.forEach((d) => st.refreshDir(d));

      const bump: Record<string, number> = {};
      for (const t of st.tabs) {
        if (!payload.paths.includes(t.path)) continue;
        if (t.kind === "markdown" || t.kind === "text" || t.kind === "html") {
          if ((await diskChanged(t.path)) !== null) bump[t.path] = (st.diskTick[t.path] ?? 0) + 1;
        } else {
          bump[t.path] = (st.diskTick[t.path] ?? 0) + 1;
        }
      }
      if (Object.keys(bump).length) useStore.setState({ diskTick: { ...useStore.getState().diskTick, ...bump } });

      // git status/history: debounce, commits and saves come in bursts
      clearTimeout(gitTimer);
      gitTimer = setTimeout(() => {
        refreshGitStatus();
        if (payload.git) useStore.setState({ gitTick: useStore.getState().gitTick + 1 });
      }, 600);
    });
    return () => { clearTimeout(gitTimer); un.then((f) => f()); };
  }, []);

  // files opened from Finder / CLI
  useEffect(() => {
    const openPaths = (paths: string[]) => {
      for (const p of paths) useStore.getState().openFile(p);
      const st = useStore.getState();
      if (!st.root && paths[0]) st.openFolder(dirname(paths[0]));
    };
    ipc.startupArgs().then(openPaths).catch(() => {});
    ipc.takePendingOpens().then(openPaths).catch(() => {});
    const un = listen("open-files", () => ipc.takePendingOpens().then(openPaths));
    return () => { un.then((f) => f()); };
  }, []);

  // links clicked inside documents
  useEffect(() => {
    const h = (e: Event) => {
      const { href, from } = (e as CustomEvent<{ href: string | null; from: string }>).detail;
      if (!href || href.startsWith("#")) return;
      if (isExternal(href)) {
        ipc.openExternal(href).catch((err) => useStore.getState().notify(String(err)));
        return;
      }
      let p = resolvePath(from, href.split("#")[0]);
      if (!/\.[a-z0-9]+$/i.test(p)) p += ".md"; // wiki-style [x](note) links
      useStore.getState().openFile(p);
    };
    window.addEventListener("lumora:open-link", h);
    return () => window.removeEventListener("lumora:open-link", h);
  }, []);

  // global shortcuts (user-configurable, see Settings)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState();
      if (st.settings) return; // the settings page records keys itself
      // ⌘1–9: fixed tab switching
      if (e.metaKey && !e.shiftKey && !e.altKey && /^Digit[1-9]$/.test(e.code)) {
        const t = st.tabs[Number(e.code.slice(5)) - 1];
        if (t) { e.preventDefault(); st.setActive(t.path); }
        return;
      }
      // ⌘+ / ⌘− / ⌘0: same zoom keys in every view
      const kind = st.tabs.find((t) => t.path === st.active)?.kind;
      if (e.metaKey && !e.altKey && (e.key === "=" || e.key === "+" || e.key === "-" || e.key === "0")
        && !(e.target as HTMLElement).closest?.(".overlay")) {
        const dir = e.key === "0" ? 0 : e.key === "-" ? -1 : 1;
        if (kind === "markdown" || kind === "text" || kind === "html") {
          e.preventDefault();
          st.setMdZoom(dir === 0 ? 1 : stepZoom(st.mdZoom, dir));
          return;
        }
        if (kind === "sheet" || kind === "pdf") { e.preventDefault(); requestZoom({ dir }); return; }
      }
      const combo = comboFromEvent(e);
      if (!combo) return;
      const id = Object.keys(st.keys).find((k) => st.keys[k] === combo);
      if (!id) return;
      e.preventDefault();
      runCommand(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // closing the window or ⌘Q: flush autosaves and ask about unsaved spreadsheets first
  useEffect(() => {
    let busy = false;
    const guard = async () => {
      if (busy) return;
      busy = true;
      try { if (await requestQuit()) await invoke("quit_app"); } finally { busy = false; }
    };
    const un1 = getCurrentWindow().onCloseRequested((e) => { e.preventDefault(); guard(); });
    const un2 = listenEvt("quit-requested", guard);
    return () => { un1.then((f) => f()); un2.then((f) => f()); };
  }, []);

  // trackpad pinch over a Markdown / text view zooms its text
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      const t = e.target as HTMLElement;
      const factor = Math.exp(-e.deltaY * 0.01);
      if (t.closest?.(".cm-editor, .reading")) {
        e.preventDefault();
        const st = useStore.getState();
        st.setMdZoom(st.mdZoom * factor);
      } else if (t.closest?.(".pdf-scroll, .sh-scroll")) {
        e.preventDefault();
        requestZoom({ factor });
      }
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

  // drag files/folders from Finder onto the window to open them
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const un = getCurrentWebview().onDragDropEvent(async ({ payload }) => {
      if (payload.type === "enter" || payload.type === "over") setDragging(true);
      else if (payload.type === "leave") setDragging(false);
      else if (payload.type === "drop") {
        setDragging(false);
        // images dropped on an open drawing go INTO the drawing; everything else opens as tabs
        const imgs = payload.paths.filter((p) => kindOf(p) === "image");
        let rest = payload.paths;
        if (imgs.length) {
          const dpr = window.devicePixelRatio || 1;
          const ev = new CustomEvent("lumora:drop-images", {
            cancelable: true,
            detail: { paths: imgs, x: payload.position.x / dpr, y: payload.position.y / dpr },
          });
          if (!window.dispatchEvent(ev)) rest = payload.paths.filter((p) => !imgs.includes(p)); // a drawing took them
        }
        await openPaths(rest);
      }
    });
    return () => { un.then((f) => f()); };
  }, []);

  // stop the webview from navigating to a file dropped outside Tauri's handler
  useEffect(() => {
    const prevent = (e: Event) => e.preventDefault();
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => { window.removeEventListener("dragover", prevent); window.removeEventListener("drop", prevent); };
  }, []);

  return (
    <div className="app">
      {sidebar && <><Sidebar /><Resizer /></>}
      <div className="main">
        <TabBar />
        <div className="workspace">
          <div className="pane"><ActiveView /></div>
          {gitPanel && <Suspense fallback={null}><GitPanel /></Suspense>}
        </div>
        <StatusBar />
      </div>
      {quickOpen && <Suspense fallback={null}><QuickOpen /></Suspense>}
      {settings && <Suspense fallback={null}><Settings /></Suspense>}
      <Confirm />
      {dragging && <div className="drop-overlay">Drop to open</div>}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/** Open dropped / picked paths: folders become the workspace, files open as tabs. */
async function openPaths(paths: string[]) {
  const st = useStore.getState();
  let folderOpened = false;
  for (const p of paths) {
    const kind = await ipc.pathKind(p).catch(() => null);
    if (kind === "dir" && !folderOpened) { folderOpened = true; await st.openFolder(p); }
    else if (kind === "file") st.openFile(p);
  }
}

export async function pickFiles() {
  const picked = await openDialog({ multiple: true, directory: false, title: "Open file" });
  if (!picked) return;
  for (const p of Array.isArray(picked) ? picked : [picked]) useStore.getState().openFile(p);
}

function runCommand(id: string) {
  const st = useStore.getState();
  switch (id) {
    case "openFile": pickFiles(); break;
    case "openFolder": pickFolder(); break;
    case "quickOpen": st.set({ quickOpen: !st.quickOpen }); break;
    case "newNote": if (st.root) newNote(st.root); break;
    case "closeTab": if (st.active) requestCloseTab(st.active); break;
    case "nextTab":
    case "prevTab": {
      const i = st.tabs.findIndex((t) => t.path === st.active);
      if (i < 0 || st.tabs.length < 2) break;
      const n = (i + (id === "nextTab" ? 1 : -1) + st.tabs.length) % st.tabs.length;
      st.setActive(st.tabs[n].path);
      break;
    }
    case "toggleSidebar": st.set({ sidebar: !st.sidebar }); break;
    case "toggleGit": st.set({ gitPanel: !st.gitPanel }); break;
    case "locateFile":
      if (!st.sidebar) st.set({ sidebar: true });
      // let the sidebar mount before asking it to reveal the file
      setTimeout(() => window.dispatchEvent(new Event("lumora:locate-file")), 0);
      break;
    case "cycleMode": {
      const order = ["live", "source", "read"] as const;
      st.set({ mdMode: order[(order.indexOf(st.mdMode) + 1) % 3] });
      break;
    }
    case "settings": st.set({ settings: !st.settings }); break;
  }
}

async function newNote(root: string) {
  const st = useStore.getState();
  const base = st.active ? dirname(st.active) : root;
  for (let i = 0; i < 1000; i++) {
    const p = `${base}/Untitled${i ? " " + i : ""}.md`;
    try {
      await ipc.createFile(p);
      await st.refreshDir(base);
      st.openFile(p);
      return;
    } catch { /* exists, try next */ }
  }
}
