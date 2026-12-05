/**
 * Spreadsheet view for .xlsx/.xlsm/.xls/.ods/.csv
 *  - SheetJS reads/writes the file, HyperFormula (~400 Excel functions) evaluates formulas.
 *  - The grid is virtualised: only on-screen cells exist in the DOM, so 100k-row sheets stay smooth.
 *  - Saving is explicit (⌘S) because SheetJS CE drops cell styling on write.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HyperFormula as HF, CellValue } from "hyperformula";
import type { WorkBook, WorkSheet } from "xlsx";
import { ipc, basename, extname } from "../lib/ipc";
import { useStore } from "../store";
import { sheetEntries, registerSheetSaver, type SheetEntry } from "../lib/sheetCache";
import { askChoice } from "../lib/confirm";
import { onZoom, stepZoom as sharedStep } from "../lib/zoom";

type XLSX = typeof import("xlsx");
let libs: Promise<{ X: XLSX; HyperFormula: typeof HF }> | null = null;
const loadLibs = () =>
  (libs ??= Promise.all([import("xlsx"), import("hyperformula")]).then(([X, H]) => ({ X: X as XLSX, HyperFormula: H.HyperFormula })));

const BASE_RH = 24;   // row height at 100%
const BASE_CH = 26;   // column header height at 100%
const BASE_RW = 52;   // row header width at 100%
const ZOOM_MIN = 0.5, ZOOM_MAX = 2.5;
const LS_ZOOM = "lumora:sheet-zoom";
const stepZoom = (z: number, dir: 1 | -1) => sharedStep(z, dir, ZOOM_MIN, ZOOM_MAX);
const clampZoom = (z: number) => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 100) / 100;
const DEF_W = 100;    // default column width
const OVERSCAN = 4;

interface SheetMeta { name: string; widths: number[]; formats: Map<string, string> }

// ---------- AutoFilter ----------
type Op = "" | "eq" | "ne" | "gt" | "ge" | "lt" | "le" | "contains" | "notContains" | "begins" | "ends";
const OPS: [Op, string][] = [
  ["", "Choose a condition…"], ["eq", "Equals"], ["ne", "Does not equal"], ["gt", "Greater than"], ["ge", "Greater or equal"],
  ["lt", "Less than"], ["le", "Less or equal"], ["contains", "Contains"], ["notContains", "Does not contain"],
  ["begins", "Begins with"], ["ends", "Ends with"],
];
/** values: allowed display texts (null = all); op/arg: optional condition. */
interface ColFilter { values: Set<string> | null; op: Op; arg: string }
const BLANK = "(Blanks)";
const isActive = (f: ColFilter) => f.values !== null || (f.op !== "" && f.arg !== "");

function passes(f: ColFilter, text: string, v: CellValue): boolean {
  if (f.values && !f.values.has(text === "" ? BLANK : text)) return false;
  if (!f.op || f.arg === "") return true;
  const argNum = Number(f.arg);
  const numeric = typeof v === "number" && f.arg.trim() !== "" && !Number.isNaN(argNum);
  const a = numeric ? (v as number) : text.toLowerCase();
  const b = numeric ? argNum : f.arg.toLowerCase();
  switch (f.op) {
    case "eq": return a === b;
    case "ne": return a !== b;
    case "gt": return a > b;
    case "ge": return a >= b;
    case "lt": return a < b;
    case "le": return a <= b;
    case "contains": return String(a).includes(String(b));
    case "notContains": return !String(a).includes(String(b));
    case "begins": return String(a).startsWith(String(b));
    case "ends": return String(a).endsWith(String(b));
  }
  return true;
}

/** Excel order: numbers < text < booleans < errors < blanks (blanks always last). */
function rank(v: CellValue) {
  if (v === null || v === undefined || v === "") return 4;
  if (typeof v === "number") return 0;
  if (typeof v === "string") return 1;
  if (typeof v === "boolean") return 2;
  return 3;
}
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
interface Pos { r: number; c: number }

const key = (r: number, c: number) => `${r}:${c}`;

// ---------- text measuring (auto-fit + overflow) ----------
const CELL_FONT = '12.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", sans-serif, "Apple Color Emoji"';
const PAD = 14;              // cell left+right padding + a little air
const FIT_MIN = 44, FIT_MAX = 420;
const FIT_SAMPLE = 3000;     // rows sampled per column: keeps auto-fit instant on huge sheets
let mctx: CanvasRenderingContext2D | null = null;
const wcache = new Map<string, number>();
function textWidth(s: string) {
  if (!s) return 0;
  const hit = wcache.get(s);
  if (hit !== undefined) return hit;
  mctx ??= document.createElement("canvas").getContext("2d");
  if (!mctx) return s.length * 7;
  mctx.font = CELL_FONT;
  const w = mctx.measureText(s).width;
  if (wcache.size > 20000) wcache.clear();
  wcache.set(s, w);
  return w;
}
const fitWidth = (maxText: number) => Math.round(Math.min(FIT_MAX, Math.max(FIT_MIN, maxText + PAD)));
const NUMERIC = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/**
 * SheetJS decodes XML numeric entities (&#128420;) with String.fromCharCode, which truncates
 * anything above U+FFFF: 🖤 U+1F5A4 becomes the private-use U+F5A4 (drawn as a box) and
 * stylised letters like 𝓻 turn into random Hangul. Files that store text as inline strings
 * with entities (common for generated .xlsx) hit this. Patch fromCharCode only while reading.
 */
function readFullUnicode<T>(fn: () => T): T {
  const orig = String.fromCharCode;
  String.fromCharCode = function (...codes: number[]) {
    if (codes.length === 1 && codes[0] > 0xffff && codes[0] <= 0x10ffff) return String.fromCodePoint(codes[0]);
    return orig.apply(String, codes);
  } as typeof String.fromCharCode;
  try { return fn(); } finally { String.fromCharCode = orig; }
}

/** JS Date (local, as SheetJS builds it) -> Excel 1900-system serial number. */
function toSerial(d: Date) {
  const utc = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
  return (utc - Date.UTC(1899, 11, 30)) / 86_400_000;
}
/** Fallback when SSF can't handle an exotic date format: ISO date (+ time if any). */
function isoFromSerial(v: number) {
  const d = new Date(Math.round(v * 86_400_000) + Date.UTC(1899, 11, 30));
  const day = d.toISOString().slice(0, 10);
  const t = d.toISOString().slice(11, 19);
  return t === "00:00:00" ? day : `${day} ${t}`;
}
const isErr = (v: CellValue): v is CellValue & { value: string } => typeof v === "object" && v !== null && "value" in v;

interface Entry extends SheetEntry { X: XLSX; hf: HF; wb: WorkBook; sheets: SheetMeta[] }
const lastWrites = new Map<string, number>();

/** Serialise the workbook (values + formulas + number formats + column widths) and write it. */
async function writeWorkbook(path: string, e: { X: XLSX; hf: HF; wb: WorkBook; sheets: SheetMeta[] }) {
  const { X, hf, wb, sheets } = e;
  const ext = extname(path);
  for (const m of sheets) {
    const id = hf.getSheetId(m.name);
    if (id === undefined) continue;
    const old = wb.Sheets[m.name] ?? {};
    const ws: WorkSheet = {};
    for (const k of Object.keys(old)) if (k.startsWith("!")) ws[k] = old[k]; // keep merges/cols/etc.
    const d = hf.getSheetDimensions(id);
    for (let r = 0; r < d.height; r++) for (let c = 0; c < d.width; c++) {
      const a = { sheet: id, row: r, col: c };
      const ser = hf.getCellSerialized(a);
      if (ser === null || ser === undefined || ser === "") continue;
      const v = hf.getCellValue(a);
      const cell: Record<string, unknown> = {};
      if (typeof ser === "string" && ser.startsWith("=")) cell.f = ser.slice(1);
      if (isErr(v)) { cell.t = "e"; cell.w = v.value; }
      else if (typeof v === "number") { cell.t = "n"; cell.v = v; }
      else if (typeof v === "boolean") { cell.t = "b"; cell.v = v; }
      else { cell.t = "s"; cell.v = v === null ? "" : String(v); }
      const z = m.formats.get(key(r, c));
      if (z) cell.z = z;
      ws[X.utils.encode_cell({ r, c })] = cell;
    }
    ws["!ref"] = d.width && d.height ? X.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: d.height - 1, c: d.width - 1 } }) : "A1";
    ws["!cols"] = m.widths.map((w) => ({ wpx: w }));
    wb.Sheets[m.name] = ws;
  }
  wb.SheetNames = sheets.map((m) => m.name);
  // serials are stored 1900-based (see toSerial), so never write the 1904 flag back
  if (wb.Workbook?.WBProps) wb.Workbook.WBProps.date1904 = false;
  if (ext === "csv") {
    const text = X.write(wb, { type: "string", bookType: "csv" }) as string;
    lastWrites.set(path, Date.now());
    await ipc.writeText(path, text);
    return;
  }
  const bookType = ext === "xls" ? "biff8" : ext === "ods" ? "ods" : ext === "csv" ? "csv" : ext === "xlsm" ? "xlsm" : "xlsx";
  const out = X.write(wb, { type: "array", bookType, compression: true }) as ArrayBuffer;
  lastWrites.set(path, Date.now());
  await ipc.writeBytes(path, new Uint8Array(out));
}

// lets the close/quit guards save a sheet even when its tab isn't the active one
registerSheetSaver(async (path) => {
  const e = sheetEntries.get(path) as Entry | undefined;
  if (!e) return;
  await writeWorkbook(path, e);
  e.dirty = false;
  useStore.getState().setDirty(path, false);
  window.dispatchEvent(new CustomEvent("lumora:sheet-saved", { detail: path }));
});

export default function SheetView({ path }: { path: string }) {
  const cached = useRef(sheetEntries.get(path) as Entry | undefined).current;
  const [ready, setReady] = useState<{ X: XLSX; hf: HF; wb: WorkBook } | null>(cached ? { X: cached.X, hf: cached.hf, wb: cached.wb } : null);
  const [sheets, setSheets] = useState<SheetMeta[]>(cached?.sheets ?? []);
  const [si, setSi] = useState(cached?.si ?? 0);
  const [rev, setRev] = useState(0); // bump to re-read values after edits
  const [sel, setSel] = useState<{ a: Pos; b: Pos }>({ a: { r: 0, c: 0 }, b: { r: 0, c: 0 } });
  const [edit, setEdit] = useState<{ value: string; from: "cell" | "bar" } | null>(null);
  const [scroll, setScroll] = useState({ x: 0, y: 0, w: 800, h: 600 });
  const [dirty, setDirtyState] = useState(cached?.dirty ?? false);
  /** AutoFilter: header row (actual index) + per-column filters; null = filter off */
  const [filter, setFilter] = useState<{ hdr: number; cols: Map<number, ColFilter> } | null>(null);
  const [menu, setMenu] = useState<{ c: number; x: number; y: number } | null>(null);
  const [ctx, setCtx] = useState<{ c: number; x: number; y: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // ---------- zoom: everything is laid out in zoomed px; stored widths stay at 100% ----------
  const [zoom, setZoomState] = useState(() => {
    try { return clampZoom(Number(localStorage.getItem(LS_ZOOM)) || 1); } catch { return 1; }
  });
  const RH = BASE_RH * zoom, CH = BASE_CH * zoom, RW = BASE_RW * zoom;
  const prevZoom = useRef(zoom);
  const setZoom = useCallback((z: number) => {
    const nz = clampZoom(z);
    setZoomState(nz);
    try { localStorage.setItem(LS_ZOOM, String(nz)); } catch { /* ignore */ }
  }, []);
  // keep the same cells in view when zooming
  useLayoutEffect(() => {
    const el = scroller.current;
    const ratio = zoom / prevZoom.current;
    prevZoom.current = zoom;
    if (!el || ratio === 1) return;
    el.scrollTop *= ratio;
    el.scrollLeft *= ratio;
  }, [zoom]);
  // ⌘+ / ⌘− / ⌘0 and pinch are routed here by App (same keys as Markdown and PDF)
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => onZoom(({ dir, factor }) => {
    const z = zoomRef.current;
    if (factor) setZoom(z * factor);
    else if (dir === 0) setZoom(1);
    else if (dir) setZoom(stepZoom(z, dir));
  }), [setZoom]);
  const notify = useStore((s) => s.notify);
  const disk = useStore((s) => s.diskTick[path] ?? 0);
  const dirtyRef = useRef(cached?.dirty ?? false);
  const skipFirstLoad = useRef(!!cached); // restored from cache -> no re-read on mount

  const setDirty = useCallback((d: boolean) => { dirtyRef.current = d; setDirtyState(d); useStore.getState().setDirty(path, d); }, [path]);

  // ---------- load ----------
  useEffect(() => {
    let live = true;
    let hf: HF | null = null;
    if (skipFirstLoad.current) { skipFirstLoad.current = false; return; }
    if (Date.now() - (lastWrites.get(path) ?? 0) < 2000 && ready) return; // echo of our own save
    if (dirtyRef.current && ready) {
      askChoice(`“${basename(path)}” changed on disk`, "You have unsaved edits in Lumora. Keep yours (saving will overwrite the file) or reload the version on disk?",
        [{ id: "keep", label: "Keep My Edits" }, { id: "reload", label: "Reload from Disk", kind: "danger" }])
        .then((r) => { if (r === "reload") { dirtyRef.current = false; setDirty(false); setRev((x) => x + 1); useStore.getState().set({ diskTick: { ...useStore.getState().diskTick, [path]: (useStore.getState().diskTick[path] ?? 0) + 1 } }); } });
      return;
    }
    (async () => {
      try {
        const [{ X, HyperFormula }, bytes] = await Promise.all([loadLibs(), ipc.readBytes(path)]);
        if (!live) return;
        const isCsv = extname(path) === "csv";
        // CSV: decode as UTF-8 ourselves (else emoji/CJK become mojibake) and keep text as typed;
        // the formula engine still recognises numbers.
        // XLSX: cellDates gives real dates for date cells and handles 1904-based workbooks.
        const wb = isCsv
          ? X.read(new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, ""), { type: "string", raw: true, cellFormula: true })
          : readFullUnicode(() => X.read(bytes, { cellFormula: true, cellNF: true, cellDates: true, dense: false }));
        const data: Record<string, (string | number | boolean | null)[][]> = {};
        const metas: SheetMeta[] = [];
        for (const name of wb.SheetNames) {
          const ws = wb.Sheets[name];
          const range = ws["!ref"] ? X.utils.decode_range(ws["!ref"]) : { s: { r: 0, c: 0 }, e: { r: -1, c: -1 } };
          const rows: (string | number | boolean | null)[][] = [];
          const formats = new Map<string, string>();
          for (let r = 0; r <= range.e.r; r++) {
            const row: (string | number | boolean | null)[] = [];
            for (let c = 0; c <= range.e.c; c++) {
              const cell = ws[X.utils.encode_cell({ r, c })];
              if (!cell) { row.push(null); continue; }
              if (cell.z && cell.z !== "General") formats.set(key(r, c), String(cell.z));
              if (cell.v instanceof Date) {
                // store as an Excel serial (1900 system) and make sure it still displays as a date
                if (!formats.has(key(r, c))) formats.set(key(r, c), "yyyy-mm-dd");
                if (!cell.f) { row.push(toSerial(cell.v)); continue; }
              }
              if (cell.f) { row.push("=" + cell.f); continue; }
              if (cell.t === "e") { row.push(cell.w ?? null); continue; }
              if (typeof cell.v === "string") {
                // Text stays text, exactly like Excel: without the leading apostrophe the formula
                // engine would turn "26/09/2027" into a date serial (46656) and "0012" into 12.
                if (isCsv && NUMERIC.test(cell.v.trim())) { row.push(Number(cell.v)); continue; }
                row.push(cell.v === "" ? null : "'" + cell.v);
                continue;
              }
              row.push((cell.v as number | boolean) ?? null);
            }
            rows.push(row);
          }
          data[name] = rows;
          const cols = ws["!cols"] ?? [];
          const widths: number[] = [];
          for (let c = 0; c <= range.e.c; c++) {
            const col = cols[c];
            const explicit = col && !col.hidden ? (col.wpx ?? (col.wch ? col.wch * 7 + 5 : 0)) : 0;
            if (explicit) { widths[c] = explicit; continue; }
            // no width in the file -> fit to content (sampled), like Excel's auto-fit
            let max = 0;
            for (let r = 0; r < rows.length && r < FIT_SAMPLE; r++) {
              const v = rows[r][c];
              if (v === null || v === undefined) continue;
              let t: string;
              if (typeof v === "string") { if (v.startsWith("=")) continue; t = v.startsWith("'") ? v.slice(1) : v; }
              else if (typeof v === "number") {
                const z = formats.get(key(r, c));
                try { t = z ? X.SSF.format(z, v) : String(+v.toPrecision(10)); } catch { t = String(v); }
              } else t = String(v);
              const w = textWidth(t);
              if (w > max) max = w;
            }
            widths[c] = max ? fitWidth(max) : DEF_W;
          }
          metas.push({ name, widths, formats });
        }
        hf = HyperFormula.buildFromSheets(data, { licenseKey: "gpl-v3", useArrayArithmetic: true, maxRows: 1_048_576, maxColumns: 16_384 });
        if (!live) { hf.destroy(); return; }
        setReady((prev) => { if (prev && prev.hf !== hf) prev.hf.destroy(); return { X, hf: hf!, wb }; });
        setSheets(metas);
        setSi((i) => Math.min(i, metas.length - 1));
        setDirty(false);
        setRev((r) => r + 1);
      } catch (e) {
        if (live) notify(`Cannot open spreadsheet: ${e instanceof Error ? e.message : e}`);
      }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, disk]);

  // keep the tab-lifetime cache in sync (formula engine is freed when the TAB closes, see App)
  useEffect(() => {
    if (ready) sheetEntries.set(path, { ...ready, sheets, si, dirty } as Entry);
  }, [ready, sheets, si, dirty, path]);
  // a save triggered from the close/quit guard
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent).detail === path) { dirtyRef.current = false; setDirtyState(false); } };
    window.addEventListener("lumora:sheet-saved", h);
    return () => window.removeEventListener("lumora:sheet-saved", h);
  }, [path]);

  const hf = ready?.hf;
  const sheetName = sheets[si]?.name;
  const sheetId = hf && sheetName !== undefined ? hf.getSheetId(sheetName) ?? 0 : 0;
  const meta = sheets[si];

  // ---------- geometry ----------
  const dims = useMemo(() => (hf ? hf.getSheetDimensions(sheetId) : { width: 0, height: 0 }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hf, sheetId, rev]);
  const nCols = Math.max(dims.width + 8, 26);
  const colX = useMemo(() => {
    const xs = new Float64Array(nCols + 1);
    for (let c = 0; c < nCols; c++) xs[c + 1] = xs[c] + (meta?.widths[c] ?? DEF_W) * zoom;
    return xs;
  }, [nCols, meta, rev, zoom]); // eslint-disable-line react-hooks/exhaustive-deps
  const totalW = colX[nCols];

  const findCol = (x: number) => {
    let lo = 0, hi = nCols - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (colX[m] <= x) lo = m; else hi = m - 1; }
    return lo;
  };
  const c0 = Math.max(0, findCol(scroll.x) - 1);
  const c1 = Math.min(nCols - 1, findCol(scroll.x + scroll.w) + 1);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScroll((s) => ({ ...s, w: el.clientWidth, h: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  // ---------- values ----------
  /** formatted value of the cell at ACTUAL row R */
  const fmt = (r: number, c: number): { text: string; num: boolean; err: boolean } => {
    if (!hf) return { text: "", num: false, err: false };
    const v = hf.getCellValue({ sheet: sheetId, row: r, col: c });
    if (v === null || v === undefined || v === "") return { text: "", num: false, err: false };
    if (isErr(v)) return { text: v.value, num: false, err: true };
    if (typeof v === "number") {
      let z = meta?.formats.get(key(r, c));
      if (!z && ready) {
        const t = hf.getCellValueDetailedType({ sheet: sheetId, row: r, col: c });
        if (t === "NUMBER_DATE" || t === "NUMBER_DATETIME" || t === "NUMBER_TIME") {
          const f = hf.getCellValueFormat({ sheet: sheetId, row: r, col: c });
          z = typeof f === "string" ? f.toLowerCase() : t === "NUMBER_TIME" ? "hh:mm:ss" : "yyyy-mm-dd";
        }
      }
      if (z && ready) {
        try { return { text: ready.X.SSF.format(z, v), num: true, err: false }; }
        catch { if (ready.X.SSF.is_date(z)) return { text: isoFromSerial(v), num: true, err: false }; }
      }
      return { text: Number.isInteger(v) ? String(v) : String(+v.toPrecision(10)), num: true, err: false };
    }
    if (typeof v === "boolean") return { text: v ? "TRUE" : "FALSE", num: false, err: false };
    return { text: String(v), num: false, err: false };
  };
  const rawAt = (r: number, c: number) => {
    if (!hf) return "";
    const v = hf.getCellSerialized({ sheet: sheetId, row: r, col: c });
    if (v === null || v === undefined) return "";
    const s = String(v);
    return s.startsWith("'") ? s.slice(1) : s;
  };

  // ---------- visible rows (display index -> actual row) ----------
  /** Like Excel's "current region": the filter/sort range runs from the header down to the
   *  first completely blank row, so totals below a gap are never sorted into the data. */
  const dataEnd = useMemo(() => {
    if (!filter || !hf) return dims.height - 1;
    const blank = (r: number) => {
      for (let c = 0; c < dims.width; c++) {
        const v = hf.getCellValue({ sheet: sheetId, row: r, col: c });
        if (v !== null && v !== "") return false;
      }
      return true;
    };
    let r = filter.hdr + 1;
    while (r < dims.height && !blank(r)) r++;
    return r - 1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter?.hdr, hf, sheetId, rev, dims.width, dims.height]);
  const vis = useMemo<Int32Array | null>(() => {
    if (!filter || !hf) return null;
    const active = [...filter.cols].filter(([, f]) => isActive(f));
    const out: number[] = [];
    for (let r = 0; r <= filter.hdr; r++) out.push(r);
    for (let r = filter.hdr + 1; r <= dataEnd; r++) {
      if (active.every(([c, f]) => passes(f, fmt(r, c).text, hf.getCellValue({ sheet: sheetId, row: r, col: c })))) out.push(r);
    }
    // everything below the region stays visible (+50 spare rows for typing)
    for (let r = dataEnd + 1; r < Math.max(dims.height, dataEnd + 1) + 50; r++) out.push(r);
    return Int32Array.from(out);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, hf, sheetId, rev, dataEnd, dims.height]);
  const rowOf = (i: number) => (vis ? (vis[i] ?? i) : i);
  const nRows = vis ? vis.length : Math.max(dims.height + 50, 100);
  const totalH = nRows * RH;
  const r0 = Math.max(0, Math.floor(scroll.y / RH) - OVERSCAN);
  const r1 = Math.min(nRows - 1, Math.ceil((scroll.y + scroll.h) / RH) + OVERSCAN);
  /** display-index based accessors used by the grid/selection */
  const display = (i: number, c: number) => fmt(rowOf(i), c);
  const raw = (i: number, c: number) => rawAt(rowOf(i), c);

  // ---------- mutations ----------
  const apply = (fn: () => void) => {
    if (!hf) return;
    try {
      fn();
      setDirty(true);
      setRev((x) => x + 1);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  };
  const setCell = (p: Pos, value: string) =>
    apply(() => hf!.setCellContents({ sheet: sheetId, row: rowOf(p.r), col: p.c }, value === "" ? null : value));

  const range = () => ({
    r0: Math.min(sel.a.r, sel.b.r), r1: Math.max(sel.a.r, sel.b.r),
    c0: Math.min(sel.a.c, sel.b.c), c1: Math.max(sel.a.c, sel.b.c),
  });

  const move = (dr: number, dc: number, extend = false) => {
    setSel((s) => {
      const b = { r: Math.max(0, Math.min(nRows - 1, s.b.r + dr)), c: Math.max(0, Math.min(nCols - 1, s.b.c + dc)) };
      requestAnimationFrame(() => scrollIntoView(b));
      return extend ? { a: s.a, b } : { a: b, b };
    });
  };
  const scrollIntoView = (p: Pos) => {
    const el = scroller.current;
    if (!el) return;
    const top = p.r * RH, left = colX[p.c], right = colX[p.c + 1];
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + RH > el.scrollTop + el.clientHeight - CH) el.scrollTop = top + RH - el.clientHeight + CH;
    if (left < el.scrollLeft) el.scrollLeft = left;
    else if (right > el.scrollLeft + el.clientWidth - RW) el.scrollLeft = right - el.clientWidth + RW;
  };

  // Enter/Tab unmounts the input, which fires blur -> guard so one edit commits exactly once
  const committing = useRef(false);
  const commitEdit = (dr = 1, dc = 0) => {
    if (!edit || committing.current) return;
    committing.current = true;
    requestAnimationFrame(() => { committing.current = false; });
    if (edit.value !== raw(sel.b.r, sel.b.c)) setCell(sel.b, edit.value);
    setEdit(null);
    const b = { r: Math.max(0, sel.b.r + dr), c: Math.max(0, sel.b.c + dc) };
    setSel({ a: b, b });
    scrollIntoView(b);
    scroller.current?.focus();
  };

  // ---------- save ----------
  const save = useCallback(async () => {
    if (!ready) return;
    try {
      await writeWorkbook(path, { ...ready, sheets });
      setDirty(false);
      notify(`Saved ${basename(path)}`);
    } catch (e) {
      notify(`Save failed: ${e instanceof Error ? e.message : e}`);
    }
  }, [ready, hf, sheets, path, notify, setDirty]);

  // ---------- keyboard ----------
  const onKey = (e: React.KeyboardEvent) => {
    if (!hf || edit) return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key;
    if (mod && k === "s") { e.preventDefault(); save(); return; }
    if (mod && e.shiftKey && k.toLowerCase() === "l") { e.preventDefault(); toggleFilter(); return; }
    if (mod && k.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey ? hf.isThereSomethingToRedo() : hf.isThereSomethingToUndo()) apply(() => (e.shiftKey ? hf.redo() : hf.undo()));
      return;
    }
    if (mod && k === "a") { e.preventDefault(); setSel({ a: { r: 0, c: 0 }, b: { r: Math.max(0, dims.height - 1), c: Math.max(0, dims.width - 1) } }); return; }
    if (mod && (k === "c" || k === "x")) {
      e.preventDefault();
      const g = range();
      const lines: string[] = [];
      for (let r = g.r0; r <= g.r1; r++) {
        const row: string[] = [];
        for (let c = g.c0; c <= g.c1; c++) row.push(display(r, c).text);
        lines.push(row.join("\t"));
      }
      navigator.clipboard.writeText(lines.join("\n"));
      if (k === "x") clearRange();
      return;
    }
    if (mod && k === "v") {
      e.preventDefault();
      navigator.clipboard.readText().then((t) => {
        const rows = t.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split("\t").map((v) => (v === "" ? null : v)));
        apply(() => hf.setCellContents({ sheet: sheetId, row: rowOf(Math.min(sel.a.r, sel.b.r)), col: Math.min(sel.a.c, sel.b.c) }, rows));
      });
      return;
    }
    const nav: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (nav[k]) {
      e.preventDefault();
      const [dr, dc] = nav[k];
      move(mod ? dr * 1000 : dr, mod ? dc * 100 : dc, e.shiftKey);
      return;
    }
    if (k === "Tab") { e.preventDefault(); move(0, e.shiftKey ? -1 : 1); return; }
    if (k === "Enter") { e.preventDefault(); if (e.shiftKey) move(-1, 0); else setEdit({ value: raw(sel.b.r, sel.b.c), from: "cell" }); return; }
    if (k === "F2") { e.preventDefault(); setEdit({ value: raw(sel.b.r, sel.b.c), from: "cell" }); return; }
    if (k === "Backspace" || k === "Delete") { e.preventDefault(); clearRange(); return; }
    if (k.length === 1 && !mod) { e.preventDefault(); setSel((s) => ({ a: s.b, b: s.b })); setEdit({ value: k, from: "cell" }); }
  };
  const clearRange = () => {
    const g = range();
    const row = Array<null>(g.c1 - g.c0 + 1).fill(null);
    if (!vis) {
      const empty = Array.from({ length: g.r1 - g.r0 + 1 }, () => row);
      apply(() => hf!.setCellContents({ sheet: sheetId, row: g.r0, col: g.c0 }, empty));
    } else {
      // only visible (filtered-in) rows are cleared, like Excel
      apply(() => hf!.batch(() => { for (let i = g.r0; i <= g.r1; i++) hf!.setCellContents({ sheet: sheetId, row: rowOf(i), col: g.c0 }, [row]); }));
    }
  };

  // ---------- mouse ----------
  const cellAt = (e: React.MouseEvent | MouseEvent): Pos => {
    const el = scroller.current!;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left + el.scrollLeft - RW;
    const y = e.clientY - rect.top + el.scrollTop - CH;
    return { r: Math.max(0, Math.min(nRows - 1, Math.floor(y / RH))), c: findCol(Math.max(0, x)) };
  };
  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".sh-colhead, .sh-rowhead, input")) return;
    if (edit) commitEdit(0, 0);
    const p = cellAt(e);
    setSel((s) => (e.shiftKey ? { a: s.a, b: p } : { a: p, b: p }));
    const mv = (ev: MouseEvent) => setSel((s) => ({ a: s.a, b: cellAt(ev) }));
    const up = () => { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", mv);
    window.addEventListener("mouseup", up);
  };

  const resizeCol = (c: number, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const start = e.clientX, w0 = colX[c + 1] - colX[c];
    const mv = (ev: MouseEvent) => {
      const w = Math.max(30, (w0 + ev.clientX - start) / zoom);
      setSheets((ss) => ss.map((m, i) => {
        if (i !== si) return m;
        const widths = m.widths.slice();
        while (widths.length <= c) widths.push(DEF_W);
        widths[c] = w;
        return { ...m, widths };
      }));
    };
    const up = () => { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); setDirty(true); };
    window.addEventListener("mousemove", mv);
    window.addEventListener("mouseup", up);
  };

  /** Fit the given columns to their displayed content (visible rows first, sampled). */
  const autoFit = (colsToFit: number[]) => {
    if (!hf) return;
    const upto = Math.min(nRows, FIT_SAMPLE);
    const next = (meta?.widths ?? []).slice();
    for (const c of colsToFit) {
      let max = 0;
      for (let i = 0; i < upto; i++) {
        const t = display(i, c).text;
        if (t) { const w = textWidth(t); if (w > max) max = w; }
      }
      while (next.length <= c) next.push(DEF_W);
      next[c] = max ? fitWidth(max) : DEF_W;
    }
    setSheets((ss) => ss.map((m, i) => (i === si ? { ...m, widths: next } : m)));
    setDirty(true);
  };
  const fitSelection = () => {
    const g = range();
    const all = g.c0 === g.c1 && g.r0 === g.r1; // single cell -> fit every used column
    const cols: number[] = [];
    const from = all ? 0 : g.c0, to = all ? Math.max(0, dims.width - 1) : g.c1;
    for (let c = from; c <= to; c++) cols.push(c);
    autoFit(cols);
  };

  const selectCol = (c: number, e: React.MouseEvent) =>
    setSel((s) => ({ a: e.shiftKey ? s.a : { r: 0, c }, b: { r: Math.max(dims.height - 1, 0), c } }));
  const selectRow = (r: number, e: React.MouseEvent) =>
    setSel((s) => ({ a: e.shiftKey ? s.a : { r, c: 0 }, b: { r, c: Math.max(dims.width - 1, 0) } }));

  // ---------- structure ----------
  const g = range();
  const insertRow = () => apply(() => hf!.addRows(sheetId, [rowOf(g.r0), 1]));
  const deleteRows = () => apply(() => {
    if (!vis) { hf!.removeRows(sheetId, [g.r0, g.r1 - g.r0 + 1]); return; }
    const actual: number[] = [];
    for (let i = g.r0; i <= g.r1; i++) actual.push(rowOf(i));
    hf!.batch(() => { for (const r of actual.sort((a, b) => b - a)) hf!.removeRows(sheetId, [r, 1]); });
  });
  const insertCol = () => apply(() => {
    hf!.addColumns(sheetId, [g.c0, 1]);
    setSheets((ss) => ss.map((m, i) => (i === si ? { ...m, widths: [...m.widths.slice(0, g.c0), DEF_W, ...m.widths.slice(g.c0)] } : m)));
  });
  const deleteCols = () => apply(() => {
    hf!.removeColumns(sheetId, [g.c0, g.c1 - g.c0 + 1]);
    setSheets((ss) => ss.map((m, i) => (i === si ? { ...m, widths: m.widths.filter((_, c) => c < g.c0 || c > g.c1) } : m)));
  });
  const addSheet = () => apply(() => {
    let n = sheets.length + 1;
    while (sheets.some((m) => m.name === `Sheet${n}`)) n++;
    const name = hf!.addSheet(`Sheet${n}`);
    setSheets((ss) => [...ss, { name, widths: [], formats: new Map() }]);
    setSi(sheets.length);
  });
  const sum = useMemo(() => {
    if (!hf || (g.r0 === g.r1 && g.c0 === g.c1)) return null;
    let s = 0, n = 0, count = 0;
    const cells = (g.r1 - g.r0 + 1) * (g.c1 - g.c0 + 1);
    if (cells > 200_000) return null;
    for (let r = g.r0; r <= g.r1; r++) for (let c = g.c0; c <= g.c1; c++) {
      const v = hf.getCellValue({ sheet: sheetId, row: rowOf(r), col: c });
      if (v !== null && v !== "") count++;
      if (typeof v === "number") { s += v; n++; }
    }
    return { s, n, count };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hf, sheetId, rev, vis, g.r0, g.r1, g.c0, g.c1]);

  const colName = (c: number) => (ready ? ready.X.utils.encode_col(c) : String(c));
  // ---------- AutoFilter / sort ----------
  const toggleFilter = () => {
    setMenu(null);
    if (filter) { setFilter(null); return; }
    const hdr = rowOf(Math.min(sel.a.r, sel.b.r));
    setFilter({ hdr: Math.min(hdr, Math.max(0, dims.height - 1)), cols: new Map() });
  };
  const setColFilter = (c: number, f: ColFilter | null) =>
    setFilter((cur) => {
      if (!cur) return cur;
      const cols = new Map(cur.cols);
      if (f && isActive(f)) cols.set(c, f); else cols.delete(c);
      return { ...cur, cols };
    });

  const rowBlank = (r: number) => {
    for (let c = 0; c < dims.width; c++) {
      const v = hf!.getCellValue({ sheet: sheetId, row: r, col: c });
      if (v !== null && v !== "") return false;
    }
    return true;
  };
  /** Excel-style "current region" around an actual row: [header row, last data row]. */
  const regionAround = (row: number): [number, number] => {
    let top = row;
    while (top > 0 && !rowBlank(top - 1)) top--;
    let end = Math.max(row, top);
    while (end + 1 < dims.height && !rowBlank(end + 1)) end++;
    return [top, end];
  };

  /** Sort the rows under the header by column c. Uses HF's row reorder so formulas follow their rows.
   *  With the filter on, the filter's header is used; otherwise the region around the active cell. */
  const sortBy = (c: number, desc: boolean) => {
    if (!hf) return;
    let hdr: number, end: number;
    if (filter) { hdr = filter.hdr; end = dataEnd; }
    else { [hdr, end] = regionAround(rowOf(sel.b.r)); }
    const start = hdr + 1;
    if (start > end) { notify("Nothing to sort — select a cell inside your data"); return; }
    const dataEnd_ = end;
    const rows: number[] = [];
    for (let r = start; r <= dataEnd_; r++) rows.push(r);
    const val = (r: number) => hf.getCellValue({ sheet: sheetId, row: r, col: c });
    rows.sort((a, b) => {
      const va = val(a), vb = val(b);
      const ra = rank(va), rb = rank(vb);
      if (ra === 4 || rb === 4) return ra - rb; // blanks last in both directions
      let d = ra - rb;
      if (!d) {
        if (typeof va === "number" && typeof vb === "number") d = va - vb;
        else d = collator.compare(fmt(a, c).text, fmt(b, c).text);
      }
      return (desc ? -d : d) || a - b; // stable
    });
    const order = Array.from({ length: dims.height }, (_, i) => i); // newRowOrder[old] = new position
    rows.forEach((old, k) => { order[old] = start + k; });
    apply(() => {
      hf.setRowOrder(sheetId, order);
      // number formats are ours (not HF's): move them with their rows
      setSheets((ss) => ss.map((m, i) => {
        if (i !== si) return m;
        const formats = new Map<string, string>();
        for (const [k, z] of m.formats) {
          const [r, cc] = k.split(":").map(Number);
          formats.set(key(order[r] ?? r, cc), z);
        }
        return { ...m, formats };
      }));
    });
    setMenu(null);
    notify(`Sorted ${rows.length} rows by ${colName(c)} ${desc ? "Z→A" : "A→Z"}`);
  };

  /** unique display values of column c below the header (for the checklist) */
  const columnValues = (c: number) => {
    if (!filter) return [];
    const seen = new Map<string, number | null>();
    for (let r = filter.hdr + 1; r <= dataEnd && seen.size < 20000; r++) {
      const t = fmt(r, c).text;
      const k = t === "" ? BLANK : t;
      if (!seen.has(k)) {
        const v = hf!.getCellValue({ sheet: sheetId, row: r, col: c });
        seen.set(k, typeof v === "number" ? v : null);
      }
    }
    return [...seen].sort((a, b) => {
      if (a[0] === BLANK) return 1;
      if (b[0] === BLANK) return -1;
      if (a[1] !== null && b[1] !== null) return a[1] - b[1];
      if (a[1] !== null) return -1;
      if (b[1] !== null) return 1;
      return collator.compare(a[0], b[0]);
    }).map(([k]) => k);
  };

  // reset the filter when switching sheets
  // eslint-disable-next-line react-hooks/rules-of-hooks
  useEffect(() => { setFilter(null); setMenu(null); }, [si]);

  if (!ready || !meta) return <div className="loading">Loading spreadsheet…</div>;

  const addrName = `${colName(sel.b.c)}${sel.b.r + 1}`;
  const barValue = edit ? edit.value : raw(sel.b.r, sel.b.c);

  const cells: React.ReactNode[] = [];
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const d = display(r, c);
      if (!d.text) continue;
      let w = colX[c + 1] - colX[c];
      let spill = false;
      // text (not numbers) that doesn't fit runs on into empty cells to the right, like Excel
      if (!d.num && !d.err) {
        const need = (textWidth(d.text) + PAD - 2) * zoom;
        for (let k = c + 1; w < need && k < nCols && k <= c1 + 4 && display(r, k).text === ""; k++) {
          w += colX[k + 1] - colX[k];
          spill = true;
        }
      }
      cells.push(
        <div key={key(r, c)} className={"sh-cell" + (d.num ? " num" : "") + (d.err ? " err" : "") + (spill ? " spill" : "")}
          title={(textWidth(d.text) + PAD) * zoom > w ? d.text : undefined}
          style={{ top: CH + r * RH, left: RW + colX[c], width: w }}>
          {d.text}
        </div>,
      );
    }
  }

  return (
    <div className="sheet">
      <div className="toolbar">
        <span className="sh-name">{addrName}</span>
        <span className="sh-fx">ƒx</span>
        <input
          className="sh-bar"
          value={barValue}
          onFocus={() => !edit && setEdit({ value: raw(sel.b.r, sel.b.c), from: "bar" })}
          onChange={(e) => setEdit({ value: e.target.value, from: "bar" })}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); commitEdit(1, 0); }
            if (e.key === "Escape") { setEdit(null); scroller.current?.focus(); }
          }}
          spellCheck={false}
        />
        <span className="sep" />
        <button className="btn sm ic" title="Auto-fit column widths (selected columns, or all when one cell is selected). Tip: double-click a column border."
          onClick={fitSelection}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4v16M20 4v16M8 12h8M8 12l3-3M8 12l3 3M16 12l-3-3M16 12l-3 3" /></svg>
          Fit
        </button>
        <button className="btn sm" title="Insert row above" onClick={insertRow}>+Row</button>
        <button className="btn sm" title="Insert column left" onClick={insertCol}>+Col</button>
        <button className="btn sm danger" title="Delete selected rows" onClick={deleteRows}>−Row</button>
        <button className="btn sm danger" title="Delete selected columns" onClick={deleteCols}>−Col</button>
        <span className="sep" />
        <button className="btn sm ic" title="Sort A→Z by the selected column" onClick={() => sortBy(sel.b.c, false)}>
          <svg viewBox="0 0 24 24"><text x="1" y="10" fontSize="10" fill="currentColor" fontWeight="700">A</text><text x="1" y="22" fontSize="10" fill="currentColor" fontWeight="700">Z</text><path d="M17 4v15m-4-4 4 4 4-4" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Sort
        </button>
        <button className="btn sm ic" title="Sort Z→A by the selected column" onClick={() => sortBy(sel.b.c, true)}>
          <svg viewBox="0 0 24 24"><text x="1" y="10" fontSize="10" fill="currentColor" fontWeight="700">Z</text><text x="1" y="22" fontSize="10" fill="currentColor" fontWeight="700">A</text><path d="M17 4v15m-4-4 4 4 4-4" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Sort
        </button>
        <button className={"btn sm ic" + (filter ? " on" : "")} title="Filter (⌘⇧L) — adds ▾ sort & filter menus to the selected header row" onClick={toggleFilter}>
          <svg viewBox="0 0 24 24"><path d="M3 4h18l-7 8.5V19l-4 2v-8.5z" stroke="currentColor" strokeWidth="1.8" fill={filter ? "currentColor" : "none"} strokeLinejoin="round" /></svg>
          Filter
        </button>
        <span className="sep" />
        <div className="seg sh-zoom" title="Zoom (⌘+ / ⌘− / ⌘0, or pinch)">
          <button onClick={() => setZoom(stepZoom(zoom, -1))} disabled={zoom <= ZOOM_MIN}>−</button>
          <button onClick={() => setZoom(1)} style={{ minWidth: 46 }}>{Math.round(zoom * 100)}%</button>
          <button onClick={() => setZoom(stepZoom(zoom, 1))} disabled={zoom >= ZOOM_MAX}>+</button>
        </div>
        <span className="sep" />
        <button className={"btn sm" + (dirty ? " primary" : "")} title="Save (⌘S) — cell styling (fonts/colours) is not preserved" onClick={save}>Save</button>
      </div>
      <div
        className="sh-scroll"
        ref={scroller}
        style={{ ["--z" as string]: zoom, ["--rh" as string]: `${RH}px` } as React.CSSProperties}
        tabIndex={0}
        onKeyDown={onKey}
        onMouseDown={onMouseDown}
        onDoubleClick={(e) => { const p = cellAt(e); setSel({ a: p, b: p }); setEdit({ value: raw(p.r, p.c), from: "cell" }); }}
        onScroll={(e) => {
          const t = e.currentTarget;
          setScroll({ x: t.scrollLeft, y: t.scrollTop, w: t.clientWidth, h: t.clientHeight });
        }}
      >
        <div style={{ width: RW + totalW, height: CH + totalH, position: "relative" }}>
          <div className="sh-colhead" style={{ width: RW + totalW, height: CH }}>
            <div className="sh-corner" style={{ width: RW, height: CH }} />
            {Array.from({ length: c1 - c0 + 1 }, (_, i) => {
              const c = c0 + i;
              const on = c >= g.c0 && c <= g.c1;
              return (
                <div key={c} className={"sh-ch" + (on ? " on" : "")} style={{ left: RW + colX[c], width: colX[c + 1] - colX[c] }}
                  onMouseDown={(e) => { if (e.button === 0) selectCol(c, e); }}
                  onContextMenu={(e) => { e.preventDefault(); setCtx({ c, x: e.clientX, y: e.clientY }); }}>
                  {colName(c)}
                  <span className="sh-resize" onMouseDown={(e) => resizeCol(c, e)}
                    onDoubleClick={(e) => { e.stopPropagation(); autoFit([c]); }} title="Drag to resize · double-click to fit" />
                </div>
              );
            })}
          </div>
          <div className="sh-rowhead" style={{ width: RW, height: totalH }}>
            {Array.from({ length: r1 - r0 + 1 }, (_, i) => {
              const r = r0 + i;
              const on = r >= g.r0 && r <= g.r1;
              const actual = rowOf(r);
              const filtered = !!vis && filter!.cols.size > 0 && actual > filter!.hdr && actual <= dataEnd;
              return <div key={r} className={"sh-rh" + (on ? " on" : "") + (filtered ? " filtered" : "")} style={{ top: r * RH }} onMouseDown={(e) => selectRow(r, e)}>{actual + 1}</div>;
            })}
          </div>
          <div className="sh-grid" style={{ left: RW, top: CH, width: totalW, height: totalH }} />
          {cells}
          <div className="sh-sel" style={{ top: CH + g.r0 * RH, left: RW + colX[g.c0], width: colX[g.c1 + 1] - colX[g.c0], height: (g.r1 - g.r0 + 1) * RH }} />
          <div className="sh-active" style={{ top: CH + sel.b.r * RH, left: RW + colX[sel.b.c], width: colX[sel.b.c + 1] - colX[sel.b.c], height: RH }} />
          {filter && Array.from({ length: Math.min(c1, Math.max(dims.width - 1, 0)) - c0 + 1 }, (_, i) => {
            const c = c0 + i;
            const on = filter.cols.has(c);
            return (
              <button key={"f" + c} className={"sh-fbtn" + (on ? " on" : "")} title={on ? "Filtered — click to edit" : "Sort & filter"}
                style={{ top: CH + filter.hdr * RH + (RH - 18) / 2, left: RW + colX[c + 1] - 21 }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  setMenu(menu?.c === c ? null : { c, x: r.right, y: r.bottom + 4 });
                }}>
                {on
                  ? <svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 4h18l-7 8.5V19l-4 2v-8.5z" /></svg>
                  : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>}
              </button>
            );
          })}
          {edit?.from === "cell" && (
            <input
              autoFocus
              className="sh-edit"
              style={{ top: CH + sel.b.r * RH, left: RW + colX[sel.b.c], minWidth: colX[sel.b.c + 1] - colX[sel.b.c], height: RH }}
              value={edit.value}
              spellCheck={false}
              onChange={(e) => setEdit({ value: e.target.value, from: "cell" })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") { e.preventDefault(); commitEdit(e.shiftKey ? -1 : 1, 0); }
                else if (e.key === "Tab") { e.preventDefault(); commitEdit(0, e.shiftKey ? -1 : 1); }
                else if (e.key === "Escape") { setEdit(null); scroller.current?.focus(); }
              }}
              onBlur={() => edit && commitEdit(0, 0)}
            />
          )}
        </div>
      </div>
      {ctx && (
        <div className="overlay" style={{ background: "transparent", padding: 0 }} onMouseDown={() => setCtx(null)} onContextMenu={(e) => { e.preventDefault(); setCtx(null); }}>
          <div className="palette sh-ctx" style={{ left: ctx.x, top: ctx.y }} onMouseDown={(e) => e.stopPropagation()}>
            <button onClick={() => { setSel((s) => ({ a: { r: s.b.r, c: ctx.c }, b: { r: s.b.r, c: ctx.c } })); sortBy(ctx.c, false); setCtx(null); }}>Sort column {colName(ctx.c)} A → Z</button>
            <button onClick={() => { setSel((s) => ({ a: { r: s.b.r, c: ctx.c }, b: { r: s.b.r, c: ctx.c } })); sortBy(ctx.c, true); setCtx(null); }}>Sort column {colName(ctx.c)} Z → A</button>
            <hr />
            <button onClick={() => { toggleFilter(); setCtx(null); }}>{filter ? "Turn filter off" : "Filter…"}</button>
            <button onClick={() => { const c = ctx.c; setCtx(null); apply(() => {
              hf!.addColumns(sheetId, [c, 1]);
              setSheets((ss) => ss.map((m, i) => (i === si ? { ...m, widths: [...m.widths.slice(0, c), DEF_W, ...m.widths.slice(c)] } : m)));
            }); }}>Insert column left</button>
            <button className="danger" onClick={() => { const c = ctx.c; setCtx(null); apply(() => {
              hf!.removeColumns(sheetId, [c, 1]);
              setSheets((ss) => ss.map((m, i) => (i === si ? { ...m, widths: m.widths.filter((_, k) => k !== c) } : m)));
            }); }}>Delete column (⌘Z to undo)</button>
          </div>
        </div>
      )}
      {menu && filter && (
        <FilterMenu
          key={menu.c}
          title={fmt(filter.hdr, menu.c).text || colName(menu.c)}
          x={menu.x} y={menu.y}
          values={columnValues(menu.c)}
          current={filter.cols.get(menu.c) ?? null}
          onSort={(desc) => sortBy(menu.c, desc)}
          onChange={(f) => setColFilter(menu.c, f)}
          onClose={() => { setMenu(null); scroller.current?.focus(); }}
        />
      )}
      <div className="sh-tabs">
        {sheets.map((m, i) => (
          <button key={m.name} className={i === si ? "on" : ""} onClick={() => { setSi(i); setSel({ a: { r: 0, c: 0 }, b: { r: 0, c: 0 } }); }}>{m.name}</button>
        ))}
        <button title="Add sheet" onClick={addSheet}>+</button>
        <span style={{ flex: 1 }} />
        {sum && <span className="sh-sum">Count {sum.count}{sum.n ? ` · Sum ${+sum.s.toPrecision(12)} · Avg ${+(sum.s / sum.n).toPrecision(10)}` : ""}</span>}
      </div>
    </div>
  );
}

const LS_AUTO = "lumora:filter-auto";

function FilterMenu({ title, x, y, values, current, onSort, onChange, onClose }: {
  title: string; x: number; y: number; values: string[]; current: ColFilter | null;
  onSort: (desc: boolean) => void; onChange: (f: ColFilter | null) => void; onClose: () => void;
}) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set(current?.values ?? values));
  const [op, setOp] = useState<Op>(current?.op ?? "");
  const [arg, setArg] = useState(current?.arg ?? "");
  const [q, setQ] = useState("");
  const [auto, setAuto] = useState(() => { try { return localStorage.getItem(LS_AUTO) !== "0"; } catch { return true; } });
  const box = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? values.filter((v) => v.toLowerCase().includes(needle)) : values;
  }, [q, values]);
  const LIMIT = 1000;

  const build = (c: Set<string>, o: Op, a: string): ColFilter => ({
    values: c.size === values.length ? null : new Set(c), op: o, arg: a,
  });
  const push = (c: Set<string>, o: Op, a: string) => { if (auto) onChange(build(c, o, a)); };

  useEffect(() => {
    const down = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", down); window.removeEventListener("keydown", key); };
  }, [onClose]);

  const allShownChecked = shown.length > 0 && shown.every((v) => checked.has(v));
  const toggleAll = () => {
    const next = new Set(checked);
    if (allShownChecked) shown.forEach((v) => next.delete(v)); else shown.forEach((v) => next.add(v));
    setChecked(next); push(next, op, arg);
  };
  const toggle = (v: string) => {
    const next = new Set(checked);
    if (next.has(v)) next.delete(v); else next.add(v);
    setChecked(next); push(next, op, arg);
  };

  // keep the popover on screen
  const left = Math.max(8, Math.min(x - 280, window.innerWidth - 296));
  const top = Math.min(y, window.innerHeight - 520);

  return (
    <div className="palette sh-fmenu" ref={box} style={{ left, top }} onMouseDown={(e) => e.stopPropagation()}>
      <div className="fm-title">{title}</div>
      <div className="fm-sec">Sort</div>
      <div className="fm-row">
        <button className="btn sm fm-half" onClick={() => onSort(false)}>A→Z  Ascending</button>
        <button className="btn sm fm-half" onClick={() => onSort(true)}>Z→A  Descending</button>
      </div>
      <div className="fm-sec">Filter</div>
      <div className="fm-row">
        <select value={op} onChange={(e) => { const o = e.target.value as Op; setOp(o); push(checked, o, arg); }}>
          {OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <input className="fm-arg" value={arg} disabled={!op} placeholder="value"
          onChange={(e) => { setArg(e.target.value); push(checked, op, e.target.value); }} />
      </div>
      <input className="fm-search" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="fm-list">
        <label className="fm-item"><input type="checkbox" checked={allShownChecked} onChange={toggleAll} /> <i>(Select All{q ? " results" : ""})</i></label>
        {shown.slice(0, LIMIT).map((v) => (
          <label key={v} className="fm-item"><input type="checkbox" checked={checked.has(v)} onChange={() => toggle(v)} /> <span>{v}</span></label>
        ))}
        {shown.length > LIMIT && <div className="fm-more">…{shown.length - LIMIT} more — refine the search</div>}
      </div>
      <div className="fm-foot">
        <label className="fm-item" style={{ flex: 1 }}>
          <input type="checkbox" checked={auto} onChange={(e) => {
            setAuto(e.target.checked);
            try { localStorage.setItem(LS_AUTO, e.target.checked ? "1" : "0"); } catch { /* ignore */ }
            if (e.target.checked) onChange(build(checked, op, arg));
          }} /> Auto apply
        </label>
        <button className="btn sm" disabled={auto} onClick={() => onChange(build(checked, op, arg))}>Apply</button>
        <button className="btn sm" onClick={() => { const all = new Set(values); setChecked(all); setOp(""); setArg(""); onChange(null); }}>Clear</button>
      </div>
    </div>
  );
}
