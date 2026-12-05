import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { ipc, basename } from "../lib/ipc";
import { FileIcon } from "./icons";
import { fileIndex as cacheRef, setFileIndex } from "../lib/fileIndex";


/** subsequence fuzzy match; rewards matches in the file name and consecutive runs */
function score(q: string, path: string, nameStart: number): number {
  let s = 0, qi = 0, run = 0;
  const p = path.toLowerCase();
  for (let i = 0; i < p.length && qi < q.length; i++) {
    if (p[i] === q[qi]) {
      run++;
      s += 1 + run * 2 + (i >= nameStart ? 3 : 0);
      qi++;
    } else run = 0;
  }
  return qi === q.length ? s - path.length * 0.01 : -1;
}

export default function QuickOpen() {
  const root = useStore((s) => s.root);
  const [files, setFiles] = useState<string[]>(cacheRef?.root === root ? cacheRef.files : []);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const close = () => useStore.setState({ quickOpen: false });
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!root || cacheRef?.root === root) return;
    ipc.listFiles(root).then((f) => { setFileIndex({ root, files: f }); setFiles(f); });
  }, [root]);

  const results = useMemo(() => {
    const query = q.toLowerCase().replace(/\s+/g, "");
    if (!query) return files.slice(0, 50);
    const scored: [number, string][] = [];
    for (const f of files) {
      const s = score(query, f.slice(root!.length + 1), f.lastIndexOf("/") - root!.length);
      if (s > 0) scored.push([s, f]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    return scored.slice(0, 50).map((x) => x[1]);
  }, [q, files, root]);

  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    listRef.current?.children[sel]?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const choose = (p?: string) => {
    if (p) useStore.getState().openFile(p);
    close();
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette">
        <input
          autoFocus
          placeholder={root ? "Go to file…" : "Open a folder first (⌘O)"}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
            else if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(results.length - 1, s + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
            else if (e.key === "Enter") choose(results[sel]);
          }}
        />
        <ul ref={listRef}>
          {results.map((p, i) => (
            <li key={p} className={i === sel ? "sel" : ""} onMouseEnter={() => setSel(i)} onMouseDown={() => choose(p)}>
              <FileIcon path={p} />
              <span>{basename(p)}</span>
              <span className="p">{p.slice((root?.length ?? 0) + 1)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
