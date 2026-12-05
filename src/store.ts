import { create } from "zustand";
import { ipc, kindOf, dirname, type Entry, type Kind } from "./lib/ipc";
import { loadKeys, saveKeys } from "./lib/shortcuts";

export interface Tab { path: string; kind: Kind }

interface State {
  root: string | null;
  tabs: Tab[];
  active: string | null;
  dirty: Record<string, boolean>;
  dirs: Record<string, Entry[]>;
  expanded: Record<string, boolean>;
  gitStatus: Record<string, string>;
  gitTick: number;
  /** bumped when a file changed on disk -> views reload if not dirty */
  diskTick: Record<string, number>;
  sidebar: boolean;
  gitPanel: boolean;
  quickOpen: boolean;
  mdMode: "live" | "source" | "read";
  toast: string | null;
  settings: boolean;
  confirm: import("./lib/confirm").ConfirmReq | null;
  /** command id -> combo */
  keys: Record<string, string>;
  /** background opacity of the glass panels, 0.1–0.95 */
  glass: number;
  setKeys(k: Record<string, string>): void;
  /** VS Code "Editor: Cursor Blinking" + "Cursor Smooth Caret Animation" */
  caretBlink: CaretBlink;
  smoothCaret: boolean;
  setCaret(p: { caretBlink?: CaretBlink; smoothCaret?: boolean }): void;
  /** text zoom for Markdown / text editors and the reading view */
  mdZoom: number;
  setMdZoom(z: number): void;
  setGlass(v: number): void;

  openFolder(path: string): Promise<void>;
  openFile(path: string): void;
  closeTab(path: string): void;
  setActive(path: string): void;
  toggleDir(path: string): Promise<void>;
  refreshDir(path: string): Promise<void>;
  setDirty(path: string, dirty: boolean): void;
  renamed(from: string, to: string): void;
  notify(msg: string): void;
  set: (p: Partial<State>) => void;
}

const LS = "lumora:session";

function readMdZoom() {
  let v = 1;
  try { v = Math.min(3, Math.max(0.5, Number(localStorage.getItem("lumora:md-zoom")) || 1)); } catch { /* default */ }
  document.documentElement.style.setProperty("--md-zoom", String(v));
  return v;
}

export type CaretBlink = "blink" | "smooth" | "phase" | "expand" | "solid";
function readCaret(): { caretBlink: CaretBlink; smoothCaret: boolean } {
  let v = { caretBlink: "expand" as CaretBlink, smoothCaret: true };
  try { v = { ...v, ...JSON.parse(localStorage.getItem("lumora:caret") || "{}") }; } catch { /* defaults */ }
  applyCaret(v);
  return v;
}
function applyCaret(v: { caretBlink: CaretBlink; smoothCaret: boolean }) {
  document.documentElement.dataset.caret = v.caretBlink;
  document.documentElement.dataset.smoothCaret = v.smoothCaret ? "on" : "off";
}

function readGlass() {
  let v = 0.42;
  try { const s = localStorage.getItem("lumora:glass"); if (s) v = Math.min(0.95, Math.max(0.1, +s)); } catch { /* default */ }
  applyGlass(v);
  return v;
}
function applyGlass(v: number) {
  document.documentElement.style.setProperty("--glass", String(v));
}
let toastTimer: ReturnType<typeof setTimeout> | undefined;

export const useStore = create<State>((set, get) => ({
  root: null,
  tabs: [],
  active: null,
  dirty: {},
  dirs: {},
  expanded: {},
  gitStatus: {},
  gitTick: 0,
  diskTick: {},
  sidebar: true,
  gitPanel: false,
  quickOpen: false,
  mdMode: "live",
  toast: null,
  settings: false,
  confirm: null,
  keys: loadKeys(),
  glass: readGlass(),
  setKeys(k) { saveKeys(k); set({ keys: k }); },
  ...readCaret(),
  mdZoom: readMdZoom(),
  setMdZoom(z) {
    const v = Math.round(Math.min(3, Math.max(0.5, z)) * 100) / 100;
    document.documentElement.style.setProperty("--md-zoom", String(v));
    try { localStorage.setItem("lumora:md-zoom", String(v)); } catch { /* ignore */ }
    set({ mdZoom: v });
  },
  setCaret(p) {
    const next = { caretBlink: p.caretBlink ?? get().caretBlink, smoothCaret: p.smoothCaret ?? get().smoothCaret };
    applyCaret(next);
    try { localStorage.setItem("lumora:caret", JSON.stringify(next)); } catch { /* ignore */ }
    set(next);
  },
  setGlass(v) {
    applyGlass(v);
    try { localStorage.setItem("lumora:glass", String(v)); } catch { /* ignore */ }
    set({ glass: v });
  },
  set: (p) => set(p),

  async openFolder(path) {
    // drop everything belonging to the previous folder so nothing lingers in memory
    set({ root: path, dirs: {}, expanded: { [path]: true }, gitStatus: {} });
    ipc.watch(path).catch((e) => get().notify(`watch failed: ${e}`));
    await get().refreshDir(path);
    refreshGitStatus();
  },

  openFile(path) {
    const { tabs } = get();
    if (!tabs.some((t) => t.path === path)) set({ tabs: [...tabs, { path, kind: kindOf(path) }] });
    set({ active: path });
  },

  closeTab(path) {
    const { tabs, active, dirty } = get();
    const i = tabs.findIndex((t) => t.path === path);
    if (i < 0) return;
    const next = tabs.filter((t) => t.path !== path);
    const { [path]: _d, ...restDirty } = dirty;
    set({
      tabs: next,
      dirty: restDirty,
      active: active === path ? (next[i] ?? next[i - 1])?.path ?? null : active,
    });
  },

  setActive: (path) => set({ active: path }),

  async toggleDir(path) {
    const open = !get().expanded[path];
    set({ expanded: { ...get().expanded, [path]: open } });
    if (open && !get().dirs[path]) await get().refreshDir(path);
  },

  async refreshDir(path) {
    try {
      const list = await ipc.listDir(path);
      set({ dirs: { ...get().dirs, [path]: list } });
    } catch {
      // directory vanished: forget it and any loaded children
      const dirs = { ...get().dirs };
      for (const k of Object.keys(dirs)) if (k === path || k.startsWith(path + "/")) delete dirs[k];
      set({ dirs });
    }
  },

  setDirty(path, d) {
    if (!!get().dirty[path] !== d) set({ dirty: { ...get().dirty, [path]: d } });
  },

  renamed(from, to) {
    const tabs = get().tabs.map((t) =>
      t.path === from || t.path.startsWith(from + "/")
        ? { path: to + t.path.slice(from.length), kind: kindOf(to + t.path.slice(from.length)) }
        : t,
    );
    const active = get().active;
    set({
      tabs,
      active: active && (active === from || active.startsWith(from + "/")) ? to + active.slice(from.length) : active,
    });
  },

  notify(msg) {
    clearTimeout(toastTimer);
    set({ toast: msg });
    toastTimer = setTimeout(() => set({ toast: null }), 3200);
  },
}));

export const refreshGitStatus = async () => {
  const root = useStore.getState().root;
  if (!root) return;
  try {
    const list = await ipc.gitStatus(root);
    const map: Record<string, string> = {};
    for (const s of list) {
      map[s.path] = s.status;
      // propagate a dot to parent folders
      let d = dirname(s.path);
      while (d.length > root.length && !map[d]) {
        map[d] = "•";
        d = dirname(d);
      }
    }
    useStore.setState({ gitStatus: map });
  } catch {
    /* not a repo */
  }
};

// ---- session persistence (tiny, localStorage is plenty — no DB needed) ----
export function restoreSession() {
  try {
    const s = JSON.parse(localStorage.getItem(LS) || "null");
    if (!s) return;
    useStore.setState({ sidebar: s.sidebar ?? true, gitPanel: !!s.gitPanel, mdMode: s.mdMode ?? "live" });
    if (s.root) useStore.getState().openFolder(s.root);
    for (const p of s.tabs ?? []) useStore.getState().openFile(p);
    if (s.active) useStore.setState({ active: s.active });
  } catch {
    /* ignore corrupt session */
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
useStore.subscribe((s, prev) => {
  if (s.root === prev.root && s.tabs === prev.tabs && s.active === prev.active && s.sidebar === prev.sidebar
    && s.gitPanel === prev.gitPanel && s.mdMode === prev.mdMode) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    localStorage.setItem(LS, JSON.stringify({
      root: s.root, tabs: s.tabs.map((t) => t.path), active: s.active,
      sidebar: s.sidebar, gitPanel: s.gitPanel, mdMode: s.mdMode,
    }));
  }, 400);
});
