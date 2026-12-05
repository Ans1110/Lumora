import { useEffect, useState } from "react";
import { fileUrl, ipc } from "../lib/ipc";
import { useStore } from "../store";
import TextEditor from "./TextEditor";
import { I } from "../components/icons";

/**
 * Rendered HTML is loaded from the asset protocol in a sandboxed iframe: relative CSS/JS/images
 * resolve against the file's folder, and the page gets an opaque origin with no access to Lumora's IPC.
 *
 * The iframe stays mounted while Source is shown (just hidden). Re-creating it on every toggle
 * cancelled in-flight asset requests, which could crash the app when switching quickly.
 * It reloads only when the file changes on disk (incl. saves from Source) or on ⟳.
 */
export default function HtmlView({ path }: { path: string }) {
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const [rev, setRev] = useState(0);
  const [sourceSeen, setSourceSeen] = useState(false);
  const disk = useStore((s) => s.diskTick[path] ?? 0);
  useEffect(() => { if (disk) setRev((r) => r + 1); }, [disk]);
  useEffect(() => { if (mode === "source") setSourceSeen(true); }, [mode]);

  return (
    <>
      <div className="toolbar">
        <div className="seg">
          <button className={mode === "preview" ? "on" : ""} onClick={() => setMode("preview")}>Preview</button>
          <button className={mode === "source" ? "on" : ""} onClick={() => setMode("source")}>Source</button>
        </div>
        <span className="sep" />
        <button className="icon-btn" title="Reload preview" onClick={() => setRev((r) => r + 1)}><I.refresh /></button>
        <span style={{ flex: 1 }} />
        <button className="btn sm ic" title="Open this file in your default web browser"
          onClick={() => ipc.openInBrowser(path).catch((e) => useStore.getState().notify(`Cannot open browser: ${e}`))}>
          <I.globe /> Open in Browser
        </button>
      </div>
      <iframe
        key={rev}
        className="html-frame"
        style={mode === "preview" ? undefined : { display: "none" }}
        src={rev ? `${fileUrl(path)}?v=${rev}` : fileUrl(path)}
        sandbox="allow-scripts allow-forms allow-popups allow-modals"
        referrerPolicy="no-referrer"
        title={path}
      />
      {/* mount the editor lazily, then keep it so its undo history survives toggling */}
      {sourceSeen && (
        <div style={mode === "source" ? { flex: 1, minHeight: 0, display: "flex" } : { display: "none" }}>
          <TextEditor path={path} mode="code" />
        </div>
      )}
    </>
  );
}
