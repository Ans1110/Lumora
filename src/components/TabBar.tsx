import { useStore } from "../store";
import { basename } from "../lib/ipc";
import { FileIcon, I } from "./icons";
import { requestCloseTab } from "../lib/closeFlow";

export default function TabBar() {
  const tabs = useStore((s) => s.tabs);
  const active = useStore((s) => s.active);
  const dirty = useStore((s) => s.dirty);
  const sidebar = useStore((s) => s.sidebar);
  const gitPanel = useStore((s) => s.gitPanel);
  const mdMode = useStore((s) => s.mdMode);
  const { setActive, set } = useStore.getState();
  const closeTab = (p: string) => { requestCloseTab(p); };
  const activeTab = tabs.find((t) => t.path === active);

  return (
    <div className="tabbar" data-tauri-drag-region="" style={{ paddingLeft: sidebar ? 6 : 84 }}>
      <div className="tab-actions" style={{ marginRight: 4 }}>
        <button className={"icon-btn" + (sidebar ? " on" : "")} title="Toggle sidebar (⌘\\)" onClick={() => set({ sidebar: !sidebar })}><I.sidebar /></button>
      </div>
      <div className="tabs" data-tauri-drag-region="">
        {tabs.map((t) => (
          <div
            key={t.path}
            className={"tab" + (t.path === active ? " active" : "")}
            onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.path); } else setActive(t.path); }}
            title={t.path}
          >
            <FileIcon path={t.path} />
            <span className="t">{basename(t.path)}</span>
            <span className="x" onMouseDown={(e) => { e.stopPropagation(); closeTab(t.path); }}>
              {dirty[t.path] ? <span className="dot" /> : <I.x className="ficon" />}
            </span>
          </div>
        ))}
      </div>
      <div className="tab-actions">
        {activeTab?.kind === "markdown" && (
          <div className="seg" title="⌘E to cycle">
            <button className={mdMode === "live" ? "on" : ""} onClick={() => set({ mdMode: "live" })}>Live</button>
            <button className={mdMode === "source" ? "on" : ""} onClick={() => set({ mdMode: "source" })}>Source</button>
            <button className={mdMode === "read" ? "on" : ""} onClick={() => set({ mdMode: "read" })}>Read</button>
          </div>
        )}
        <button className="icon-btn" title="Quick open (⌘P)" onClick={() => set({ quickOpen: true })}><I.search /></button>
        <button className="icon-btn" title="Settings (⌘,)" onClick={() => set({ settings: true })}><I.gear /></button>
        <button className={"icon-btn" + (gitPanel ? " on" : "")} title="Git history (⌘⇧H)" onClick={() => set({ gitPanel: !gitPanel })}><I.git /></button>
      </div>
    </div>
  );
}
