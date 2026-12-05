import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { open, save } from "@tauri-apps/plugin-dialog";
import { confirmDanger } from "../lib/confirm";
import { onZoom, stepZoom } from "../lib/zoom";
import { ipc, basename } from "../lib/ipc";
import { useStore } from "../store";
import { I } from "../components/icons";

// The modern pdf.js 6 build uses JS features WKWebView doesn't ship yet (Map#getOrInsertComputed,
// Math.sumPrecise, Uint8Array.fromBase64…) -> blank pages. The legacy build carries polyfills.
type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjsP: Promise<PdfJs> | null = null;
/** pdf.js (+ its worker) is loaded only when the first PDF is opened. */
function pdfjs() {
  pdfjsP ??= Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")]).then(
    ([lib, worker]) => {
      lib.GlobalWorkerOptions.workerSrc = worker.default;
      return lib;
    },
  );
  return pdfjsP;
}

interface Size { w: number; h: number }
const GAP = 14 + 6; // margin + label room

/** "1-3, 7" -> [1,2,3,7] (1-based, clamped, deduped) */
function parsePages(s: string, max: number): number[] {
  const out = new Set<number>();
  for (const part of s.split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) continue;
    const a = +m[1], b = m[2] ? +m[2] : a;
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= max) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}
const fmtPages = (p: number[]) => {
  const r: string[] = [];
  for (let i = 0; i < p.length; i++) {
    let j = i;
    while (j + 1 < p.length && p[j + 1] === p[j] + 1) j++;
    r.push(i === j ? `${p[i]}` : `${p[i]}-${p[j]}`);
    i = j;
  }
  return r.join(",");
};

export default function PdfView({ path }: { path: string }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [lib, setLib] = useState<PdfJs | null>(null);
  const [base, setBase] = useState<Size[]>([]);
  const [scale, setScale] = useState(0); // 0 = fit width on load
  const [rotation, setRotation] = useState(0);
  const [current, setCurrent] = useState(1);
  const [visible, setVisible] = useState<Set<number>>(new Set());
  const [sel, setSel] = useState("");
  const [busy, setBusy] = useState(false);
  const [rev, setRev] = useState(0);
  const disk = useStore((s) => s.diskTick[path] ?? 0);
  const notify = useStore((s) => s.notify);
  const openFile = useStore((s) => s.openFile);
  const scroller = useRef<HTMLDivElement>(null);
  const pageEls = useRef<(HTMLDivElement | null)[]>([]);

  // ---- load / reload document ----
  useEffect(() => {
    let cancelled = false;
    let task: ReturnType<PdfJs["getDocument"]> | null = null;
    (async () => {
      try {
        const [pdf, data] = await Promise.all([pdfjs(), ipc.readBytes(path)]);
        if (cancelled) return;
        task = pdf.getDocument({ data, enableXfa: false });
        const d = await task.promise;
        if (cancelled) return;
        const first = (await d.getPage(1)).getViewport({ scale: 1 });
        setLib(pdf);
        setBase(Array.from({ length: d.numPages }, () => ({ w: first.width, h: first.height })));
        setDoc(d);
      } catch (e) {
        if (!cancelled) notify(`PDF error: ${e}`);
      }
    })();
    return () => {
      cancelled = true;
      setDoc(null);
      setVisible(new Set());
      task?.destroy(); // frees worker-side memory for this document
    };
  }, [path, rev, disk, notify]);

  // fit width the first time
  useEffect(() => {
    if (doc && scale === 0 && base[0] && scroller.current) {
      setScale(Math.min(2, Math.max(0.4, (scroller.current.clientWidth - 64) / base[0].w)));
    }
  }, [doc, base, scale]);

  const swapped = rotation % 180 !== 0;
  const sizeOf = useCallback(
    (i: number): Size => {
      const b = base[i] ?? base[0] ?? { w: 612, h: 792 };
      const s = scale || 1;
      return swapped ? { w: b.h * s, h: b.w * s } : { w: b.w * s, h: b.h * s };
    },
    [base, scale, swapped],
  );

  // ---- virtualisation: only pages near the viewport own a canvas ----
  useEffect(() => {
    const root = scroller.current;
    if (!root || !doc) return;
    const io = new IntersectionObserver(
      (entries) => {
        setVisible((prev) => {
          const next = new Set(prev);
          for (const e of entries) {
            const n = Number((e.target as HTMLElement).dataset.page);
            if (e.isIntersecting) next.add(n);
            else next.delete(n);
          }
          return next;
        });
      },
      { root, rootMargin: "150% 0px" },
    );
    pageEls.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, [doc, base.length]);

  const onScroll = useCallback(() => {
    const root = scroller.current;
    if (!root) return;
    const mid = root.scrollTop + root.clientHeight / 3;
    let n = 1;
    for (const el of pageEls.current) {
      if (el && el.offsetTop <= mid) n = Number(el.dataset.page);
      else break;
    }
    setCurrent(n);
  }, []);

  const goto = (n: number) => {
    const el = pageEls.current[n - 1];
    if (el && scroller.current) scroller.current.scrollTop = el.offsetTop - 12;
  };

  const clampScale = (s: number) => Math.min(5, Math.max(0.25, s));
  const stepTo = (dir: 1 | -1) => setScale((s) => stepZoom(s || 1, dir, 0.25, 5));
  const fit = () => scroller.current && base[0] && setScale((scroller.current.clientWidth - 64) / (swapped ? base[0].h : base[0].w));
  // shared zoom keys (⌘+ / ⌘− / ⌘0 = fit width) and pinch, routed by App
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useEffect(() => onZoom(({ dir, factor }) => {
    if (factor) setScale((s) => clampScale((s || 1) * factor));
    else if (dir === 0) fitRef.current();
    else if (dir) stepTo(dir);
  }), []);
  // keep the same part of the document in view while zooming
  const prevScale = useRef(scale);
  useLayoutEffect(() => {
    const el = scroller.current;
    const prev = prevScale.current;
    prevScale.current = scale;
    if (!el || !prev || !scale || prev === scale) return;
    const r = scale / prev;
    el.scrollTop = (el.scrollTop + el.clientHeight / 2) * r - el.clientHeight / 2;
    el.scrollLeft *= r;
  }, [scale]);

  const numPages = doc?.numPages ?? 0;
  const picked = useMemo(() => new Set(parsePages(sel, numPages)), [sel, numPages]);
  const targets = () => (picked.size ? [...picked] : [current]);
  const togglePick = (n: number, e: React.MouseEvent) => {
    if (!(e.metaKey || e.shiftKey)) return;
    e.preventDefault();
    const s = new Set(picked);
    if (s.has(n)) s.delete(n);
    else s.add(n);
    setSel(fmtPages([...s].sort((a, b) => a - b)));
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      notify(label);
    } catch (e) {
      notify(`Failed: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const stem = basename(path).replace(/\.pdf$/i, "");
  const dir = path.slice(0, path.lastIndexOf("/"));

  const actRotate = async () => {
    if (!(await confirmDanger("Rotate pages?", `Rotate page(s) ${fmtPages(targets())} by 90° and save over “${basename(path)}”. This changes the file on disk.`, "Rotate & Save"))) return;
    run(`Rotated page ${fmtPages(targets())}`, async () => {
      await ipc.pdfRotate(path, targets(), 90, path);
      setRev((r) => r + 1);
    });
  };
  const actDelete = async () => {
    const t = targets();
    if (!(await confirmDanger("Delete pages?", `Permanently remove page(s) ${fmtPages(t)} from “${basename(path)}”. This can't be undone in Lumora (git history or a backup can restore it).`, "Delete Pages"))) return;
    run(`Deleted ${t.length} page(s)`, async () => {
      await ipc.pdfDelete(path, t, path);
      setSel("");
      setRev((r) => r + 1);
    });
  };
  const actExtract = async () => {
    const t = targets();
    const out = await save({ defaultPath: `${dir}/${stem}-p${fmtPages(t)}.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!out) return;
    run(`Extracted to ${basename(out)}`, async () => {
      await ipc.pdfExtract(path, t, out);
      openFile(out);
    });
  };
  const actMerge = async () => {
    const more = await open({ multiple: true, filters: [{ name: "PDF", extensions: ["pdf"] }], title: "PDFs to append" });
    if (!more || (Array.isArray(more) && !more.length)) return;
    const list = [path, ...(Array.isArray(more) ? more : [more])];
    const out = await save({ defaultPath: `${dir}/${stem}-merged.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!out) return;
    run(`Merged ${list.length} files`, async () => {
      await ipc.pdfMerge(list, out);
      openFile(out);
    });
  };

  return (
    <>
      <div className="toolbar">
        <button className="icon-btn" title="Zoom out (⌘−)" onClick={() => stepTo(-1)}><I.zoomOut /></button>
        <span className="lbl" style={{ width: 42, textAlign: "center" }}>{Math.round((scale || 1) * 100)}%</span>
        <button className="icon-btn" title="Zoom in (⌘+)" onClick={() => stepTo(1)}><I.zoomIn /></button>
        <button className="icon-btn" title="Fit width (⌘0)" onClick={fit}><I.fit /></button>
        <button className="icon-btn" title="Rotate view" onClick={() => setRotation((r) => (r + 90) % 360)}><I.rotate /></button>
        <span className="sep" />
        <input
          className="num" value={current}
          onChange={(e) => { const n = +e.target.value; if (n >= 1 && n <= numPages) goto(n); }}
        />
        <span className="lbl">/ {numPages}</span>
        <span className="sep" />
        <span className="lbl">Pages</span>
        <input className="sel" placeholder={`current (${current})`} value={sel} onChange={(e) => setSel(e.target.value)} title="e.g. 1-3,7 — or ⌘-click pages" />
        <button className="icon-btn" disabled={busy} title="Rotate pages 90° (saves file)" onClick={actRotate}><I.restore /></button>
        <button className="icon-btn" disabled={busy} title="Extract pages to new PDF" onClick={actExtract}><I.scissors /></button>
        <button className="icon-btn" disabled={busy} title="Delete pages (saves file)" onClick={actDelete}><I.trash /></button>
        <button className="icon-btn" disabled={busy} title="Merge with other PDFs…" onClick={actMerge}><I.merge /></button>
      </div>
      <div className="pdf-scroll" ref={scroller} onScroll={onScroll}>
        {!doc && <div className="loading">Loading PDF…</div>}
        {doc && lib && base.map((_, i) => {
          const n = i + 1;
          const sz = sizeOf(i);
          return (
            <div
              key={n}
              data-page={n}
              ref={(el) => { pageEls.current[i] = el; }}
              className={"pdf-page" + (picked.has(n) ? " picked" : "")}
              style={{ width: sz.w, height: sz.h, marginBottom: GAP }}
              onMouseDown={(e) => togglePick(n, e)}
            >
              {visible.has(n) && (
                <PdfPage doc={doc} lib={lib} n={n} scale={scale || 1} rotation={rotation}
                  onSize={(w, h) => setBase((b) => {
                    if (b[i] && Math.abs(b[i].w - w) < 0.5 && Math.abs(b[i].h - h) < 0.5) return b;
                    const c = b.slice(); c[i] = { w, h }; return c;
                  })} />
              )}
              <div className="pn">{n}</div>
            </div>
          );
        })}
      </div>
    </>
  );
}

const PdfPage = memo(function PdfPage({ doc, lib, n, scale, rotation, onSize }: {
  doc: PDFDocumentProxy; lib: PdfJs; n: number; scale: number; rotation: number; onSize: (w: number, h: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const onSizeRef = useRef(onSize);
  onSizeRef.current = onSize;

  useEffect(() => {
    let page: PDFPageProxy | null = null;
    let task: RenderTask | null = null;
    let text: InstanceType<PdfJs["TextLayer"]> | null = null;
    let dead = false;
    const canvas = canvasRef.current!;
    // small delay so fast scrolling past a page doesn't start (and immediately cancel) renders
    const timer = setTimeout(async () => {
      try {
        page = await doc.getPage(n);
        if (dead) return;
        const unrotated = page.getViewport({ scale: 1, rotation: 0 });
        onSizeRef.current(unrotated.width, unrotated.height);
        const vp = page.getViewport({ scale, rotation });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        task = page.render({
          canvas,
          canvasContext: canvas.getContext("2d")!,
          viewport: vp,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await task.promise;
        if (dead || !textRef.current) return;
        const div = textRef.current;
        div.replaceChildren();
        div.style.setProperty("--total-scale-factor", String(scale));
        div.style.setProperty("--scale-factor", String(scale));
        text = new lib.TextLayer({ textContentSource: page.streamTextContent(), container: div, viewport: vp });
        await text.render();
      } catch (e) {
        if ((e as { name?: string })?.name !== "RenderingCancelledException" && !dead) console.error(`pdf page ${n}:`, e);
      }
    }, 60);
    return () => {
      dead = true;
      clearTimeout(timer);
      task?.cancel();
      text?.cancel();
      // release the bitmap immediately – WebKit otherwise holds it until GC
      canvas.width = 0;
      canvas.height = 0;
      page?.cleanup();
    };
  }, [doc, lib, n, scale, rotation]);

  return (
    <>
      <canvas ref={canvasRef} />
      <div ref={textRef} className="textLayer" />
    </>
  );
});
