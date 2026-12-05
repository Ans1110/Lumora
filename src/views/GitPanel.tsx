import { lazy, Suspense, useEffect, useState } from "react";
import { confirmDanger } from "../lib/confirm";
import { ipc, basename, kindOf, type Commit, type RepoInfo } from "../lib/ipc";
import { loadDoc, markSaved, peekDoc } from "../lib/docs";
import { useStore } from "../store";
import { I } from "../components/icons";

const DiffView = lazy(() => import("./DiffView"));

const rel = (t: number) => {
  const s = Date.now() / 1000 - t;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t * 1000).toLocaleDateString();
};

export default function GitPanel() {
  const active = useStore((s) => s.active);
  const gitTick = useStore((s) => s.gitTick);
  const [info, setInfo] = useState<RepoInfo | null>(null);
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [open, setOpen] = useState<Commit | null>(null);

  useEffect(() => {
    if (!active) { setInfo(null); setCommits(null); return; }
    let live = true;
    setCommits(null);
    ipc.gitInfo(active).then(async (i) => {
      if (!live) return;
      setInfo(i);
      if (!i) { setCommits([]); return; }
      const list = await ipc.gitHistory(active).catch(() => []);
      if (live) setCommits(list);
    });
    return () => { live = false; };
  }, [active, gitTick]);

  return (
    <aside className="gitpanel">
      <div className="head" data-tauri-drag-region="">
        <I.git className="ficon" />
        <span style={{ flex: 1 }}>History</span>
        {info?.branch && <span style={{ color: "var(--purple)", textTransform: "none" }}>{info.branch}</span>}
      </div>
      {!active && <div className="note">Open a file to see its history.</div>}
      {active && info === null && commits !== null && <div className="note">This file is not inside a git repository.</div>}
      {active && commits === null && <div className="note">Loading…</div>}
      {info && commits?.length === 0 && <div className="note">No commits touch this file yet.</div>}
      <div className="list">
        {commits?.map((c) => (
          <div key={c.id} className={"commit" + (open?.id === c.id ? " sel" : "")} onClick={() => setOpen(c)}>
            <div className="s">{c.summary || "(no message)"}</div>
            <div className="m">
              <span className="h">{c.id.slice(0, 7)}</span>
              <span>{c.author}</span>
              <span>{rel(c.time)}</span>
              <span style={{ flex: 1 }} />
              <span className="add">+{c.additions}</span>
              <span className="del">−{c.deletions}</span>
            </div>
          </div>
        ))}
      </div>
      {open && active && <CommitModal path={active} commit={open} onClose={() => setOpen(null)} />}
    </aside>
  );
}

function CommitModal({ path, commit, onClose }: { path: string; commit: Commit; onClose: () => void }) {
  const [mode, setMode] = useState<"commit" | "current">("commit");
  const [pair, setPair] = useState<[string, string] | null>(null);
  const isText = kindOf(path) === "markdown" || kindOf(path) === "text" || kindOf(path) === "html" || kindOf(path) === "excalidraw";

  useEffect(() => {
    let live = true;
    setPair(null);
    (async () => {
      const at = (await ipc.gitFileAt(path, commit.id)) ?? "";
      const left = mode === "commit"
        ? (await ipc.gitFileBefore(path, commit.id)) ?? ""
        : at;
      const right = mode === "commit" ? at : peekDoc(path) ?? (await ipc.readText(path).catch(() => ""));
      if (live) setPair([left, right]);
    })();
    return () => { live = false; };
  }, [path, commit.id, mode]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const restore = async () => {
    if (!(await confirmDanger("Restore this version?", `Replace the current “${basename(path)}” with the version from ${commit.id.slice(0, 7)} (“${commit.summary}”). Uncommitted changes in the file will be lost.`, "Restore"))) return;
    const text = await ipc.gitFileAt(path, commit.id);
    if (text === null) return;
    await loadDoc(path).catch(() => "");
    await ipc.writeText(path, text);
    markSaved(path, text);
    const st = useStore.getState();
    st.set({ diskTick: { ...st.diskTick, [path]: (st.diskTick[path] ?? 0) + 1 } });
    st.notify(`Restored ${basename(path)} @ ${commit.id.slice(0, 7)}`);
    onClose();
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="modal-head">
          <span className="t"><b>{commit.summary}</b> <span style={{ color: "var(--muted)" }}>· {commit.id.slice(0, 7)} · {commit.author}</span></span>
          <div className="seg">
            <button className={mode === "commit" ? "on" : ""} onClick={() => setMode("commit")}>Changes in commit</button>
            <button className={mode === "current" ? "on" : ""} onClick={() => setMode("current")}>vs current</button>
          </div>
          {isText && <button className="btn" onClick={restore}><span style={{ verticalAlign: "-2px" }}><I.restore className="ficon" /></span> Restore</button>}
          <button className="icon-btn" onClick={onClose}><I.x /></button>
        </div>
        <div className="modal-body">
          {!isText ? <div className="note" style={{ padding: 20 }}>Binary file – diff not shown.</div>
            : pair ? <Suspense fallback={<div className="loading">…</div>}><DiffView a={pair[0]} b={pair[1]} md={kindOf(path) === "markdown"} /></Suspense>
            : <div className="loading">Loading…</div>}
        </div>
      </div>
    </div>
  );
}
