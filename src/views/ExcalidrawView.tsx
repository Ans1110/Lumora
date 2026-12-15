import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ipc, debounce, basename, dirname, extname } from "../lib/ipc";
import {
  isObsidianExcalidraw,
  parseObsidian,
  serializeObsidian,
} from "../lib/obsidianExcalidraw";
import { fileIndex, setFileIndex } from "../lib/fileIndex";
import { useStore } from "../store";
import "@excalidraw/excalidraw/index.css";

// Fonts are bundled in /fonts (see scripts/copy-excalidraw-fonts.mjs) -> fully offline.
(window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH =
  "/";
// Coalesce canvas re-renders to one per animation frame (big win when zooming large scenes).
(
  window as unknown as { EXCALIDRAW_THROTTLE_RENDER: boolean }
).EXCALIDRAW_THROTTLE_RENDER = true;

import {
  Excalidraw,
  serializeAsJSON,
  getSceneVersion,
  restore,
  convertToExcalidrawElements,
  exportToBlob,
  exportToSvg,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { texToSvg } from "../lib/latex";
import {
  toDisplay,
  toStored,
  LATEX_COLORS,
  BG_COLORS,
  DEFAULT_LATEX_COLOR,
} from "../lib/excaliColor";
import { I } from "../components/icons";

type Scene = ReturnType<typeof restore>;

/** Obsidian-format bookkeeping needed to write the note back faithfully. */
interface ObsMeta {
  raw: string;
  compressed: boolean;
  embeddedIds: Set<string>;
  newLinks: Map<string, string>;
}

interface ImageEl {
  id: string;
  type: string;
  fileId?: string | null;
  isDeleted?: boolean;
  customData?: { latex?: string; latexColor?: string };
}

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
const LS_PROPS = "lumora:excali-hide-props";
const LS_LATEX_COLOR = "lumora:latex-color";

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  bmp: "image/bmp",
};

/** Obsidian links are often just a file name ("shortest path") -> search the vault. */
async function resolveVaultLink(
  docPath: string,
  link: string,
): Promise<string | null> {
  const root = useStore.getState().root;
  const candidates = [
    `${dirname(docPath)}/${link}`,
    ...(root ? [`${root}/${link}`] : []),
  ];
  for (const c of candidates) {
    if (await ipc.exists(c).catch(() => false)) return c;
  }
  if (!root) return null;
  let files = fileIndex?.root === root ? fileIndex.files : null;
  if (!files) {
    files = await ipc.listFiles(root);
    setFileIndex({ root, files });
  }
  const name = basename(link);
  return (
    files.find((f) => f.endsWith("/" + link)) ??
    files.find((f) => basename(f) === name) ??
    null
  );
}

async function loadEmbedded(
  docPath: string,
  list: { id: string; link: string }[],
) {
  const out: Record<string, unknown> = {};
  await Promise.all(
    list.map(async ({ id, link }) => {
      const mime = MIME[extname(link)];
      if (!mime) return; // embedded notes/pdfs are not rendered here
      const p = await resolveVaultLink(docPath, link).catch(() => null);
      if (!p) return;
      const bytes = await ipc.readBytes(p);
      const dataURL = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.readAsDataURL(new Blob([bytes], { type: mime }));
      });
      out[id] = { id, mimeType: mime, dataURL, created: Date.now() };
    }),
  );
  return out;
}

/**
 * This whole module (≈ several MB) is a separate chunk, imported lazily the first time
 * an .excalidraw file is opened.
 */
export default function ExcalidrawView({ path }: { path: string }) {
  const [scene, setScene] = useState<Scene | null>(null);
  const [loadRev, setLoadRev] = useState(0);
  const [hideProps, setHideProps] = useState(() => {
    try {
      return localStorage.getItem(LS_PROPS) === "1";
    } catch {
      return false;
    }
  });
  const [latex, setLatex] = useState<{
    tex: string;
    color: string;
    editId?: string;
  } | null>(null);
  const [bgOpen, setBgOpen] = useState(false);
  const [bg, setBg] = useState("#ffffff");
  const lastBg = useRef<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const version = useRef(-1);
  const lastElements = useRef<readonly unknown[] | null>(null);
  const lastWrite = useRef(0);
  const obs = useRef<ObsMeta | null>(null);
  /** fileId -> LaTeX source for every formula image in this drawing */
  const equations = useRef(new Map<string, string>());
  const disk = useStore((s) => s.diskTick[path] ?? 0);

  useEffect(() => {
    let live = true;
    ipc.readText(path).then(
      async (raw) => {
        if (!live) return;
        // ignore the watcher echo of our own save
        if (Date.now() - lastWrite.current < 1500 && scene) return;
        let data: Record<string, unknown> = {};
        equations.current = new Map();
        try {
          if (path.endsWith(".md") || isObsidianExcalidraw(raw)) {
            const d = parseObsidian(raw);
            const files: Record<string, unknown> = {
              ...((d.scene.files as object) ?? {}),
              ...(await loadEmbedded(path, d.embedded)),
            };
            // Obsidian keeps formulas as `id: $$tex$$`; render them back to images
            await Promise.all(
              [...d.equations].map(async ([id, tex]) => {
                try {
                  const r = await texToSvg(tex, DEFAULT_LATEX_COLOR);
                  files[id] = {
                    id,
                    mimeType: "image/svg+xml",
                    dataURL: r.dataURL,
                    created: Date.now(),
                  };
                  equations.current.set(id, tex);
                } catch {
                  /* leave missing */
                }
              }),
            );
            data = { ...d.scene, files };
            obs.current = {
              raw,
              compressed: d.compressed,
              embeddedIds: new Set(d.embedded.map((e) => e.id)),
              newLinks: new Map(),
            };
          } else {
            data = raw.trim() ? JSON.parse(raw) : {};
            obs.current = null;
          }
          const files = (data.files ??= {}) as Record<string, unknown>;
          await Promise.all(
            ((data.elements as ImageEl[]) ?? []).map(async (el) => {
              if (
                el.type !== "image" ||
                !el.fileId ||
                !el.customData?.latex ||
                el.isDeleted
              )
                return;
              const tex = el.customData.latex;
              equations.current.set(el.fileId, tex);
              // re-render with the stored colour (older formulas were baked in a colour that the dark theme inverted)
              try {
                const r = await texToSvg(
                  tex,
                  el.customData.latexColor ?? DEFAULT_LATEX_COLOR,
                );
                files[el.fileId] = {
                  ...(files[el.fileId] as object),
                  id: el.fileId,
                  mimeType: "image/svg+xml",
                  dataURL: r.dataURL,
                };
              } catch {
                /* keep the existing image */
              }
            }),
          );
        } catch (e) {
          useStore
            .getState()
            .notify(`Invalid drawing: ${e instanceof Error ? e.message : e}`);
        }
        if (!live) return;
        const restored = restore(data as never, null, null);
        version.current = getSceneVersion(restored.elements);
        lastBg.current = restored.appState.viewBackgroundColor ?? null;
        setBg(restored.appState.viewBackgroundColor ?? "#ffffff");
        setScene(restored);
        setLoadRev((r) => r + 1);
      },
      (e) => useStore.getState().notify(`Cannot open: ${e}`),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, disk]);

  const write = useCallback(
    (elements: readonly unknown[], appState: unknown, files: unknown) => {
      let out: string;
      const meta = obs.current;
      if (meta) {
        const live = new Set(
          (elements as ImageEl[])
            .filter((e) => !e.isDeleted && e.fileId)
            .map((e) => e.fileId!),
        );
        const links = new Map(
          [...meta.newLinks].filter(([id]) => live.has(id)),
        );
        const eq = new Map(
          [...equations.current].filter(([id]) => live.has(id)),
        );
        // vault images stay links and formulas stay `$$tex$$`; neither is inlined into the JSON
        const own = Object.fromEntries(
          Object.entries((files ?? {}) as Record<string, unknown>).filter(
            ([id]) => !meta.embeddedIds.has(id) && !eq.has(id),
          ),
        );
        const json = serializeAsJSON(
          elements as never,
          appState as never,
          own as never,
          "local",
        );
        out = serializeObsidian(
          meta.raw,
          json,
          meta.compressed,
          elements,
          eq,
          links,
        );
        meta.raw = out;
      } else {
        out = serializeAsJSON(
          elements as never,
          appState as never,
          files as never,
          "local",
        );
      }
      lastWrite.current = Date.now();
      pending.current = null;
      ipc
        .writeText(path, out)
        .then(() => useStore.getState().setDirty(path, false))
        .catch((e) => useStore.getState().notify(`Save failed: ${e}`));
    },
    [path],
  );

  const persist = useMemo(() => debounce(write, 800), [write]);
  // remember the latest pending scene so it can be written immediately (tab switch / quit)
  const pending = useRef<[readonly unknown[], unknown, unknown] | null>(null);
  useEffect(() => {
    const flush = () => {
      if (!pending.current) return;
      persist.cancel();
      const args = pending.current;
      pending.current = null;
      write(...args);
    };
    const onFlush = (e: Event) => {
      flush();
      (e as CustomEvent<Promise<unknown>[]>).detail.push(
        new Promise((r) => setTimeout(r, 150)),
      );
    };
    window.addEventListener("lumora:flush", onFlush);
    return () => {
      window.removeEventListener("lumora:flush", onFlush);
      flush();
    };
  }, [persist, write]);

  const toggleProps = useCallback(() => {
    setHideProps((h) => {
      try {
        localStorage.setItem(LS_PROPS, h ? "0" : "1");
      } catch {
        /* ignore */
      }
      return !h;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ".") {
        e.preventDefault();
        toggleProps();
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "m"
      ) {
        e.preventDefault();
        openLatex();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toggleProps]);

  // Finder → drop image(s) onto the canvas: insert at the drop point (App routes the event here)
  useEffect(() => {
    const onDrop = async (e: Event) => {
      const a = api.current;
      if (!a) return;
      e.preventDefault(); // tell App we took the images
      const { paths, x, y } = (
        e as CustomEvent<{ paths: string[]; x: number; y: number }>
      ).detail;
      const st = a.getAppState();
      let { x: sx, y: sy } = viewportCoordsToSceneCoords(
        { clientX: x, clientY: y },
        st,
      );
      const added: unknown[] = [];
      for (const p of paths) {
        try {
          const mime = MIME[extname(p)];
          if (!mime) continue;
          const bytes = await ipc.readBytes(p);
          const blob = new Blob([bytes], { type: mime });
          const dataURL = await new Promise<string>((res, rej) => {
            const r = new FileReader();
            r.onload = () => res(r.result as string);
            r.onerror = rej;
            r.readAsDataURL(blob);
          });
          // natural size, capped so a 4000px photo doesn't swamp the canvas
          const img = new Image();
          img.src = dataURL;
          await img.decode();
          const k = Math.min(
            1,
            600 / Math.max(img.naturalWidth, img.naturalHeight, 1),
          );
          const w = Math.max(8, img.naturalWidth * k),
            h = Math.max(8, img.naturalHeight * k);
          const fileId = newId();
          a.addFiles([
            {
              id: fileId as never,
              mimeType: mime as never,
              dataURL: dataURL as never,
              created: Date.now(),
            },
          ]);
          // Obsidian drawing + image inside the vault -> store as [[link]] like the Obsidian plugin does
          const root = useStore.getState().root;
          if (obs.current && root && p.startsWith(root + "/")) {
            obs.current.newLinks.set(fileId, p.slice(root.length + 1));
            obs.current.embeddedIds.add(fileId);
          }
          const [el] = convertToExcalidrawElements([
            {
              type: "image",
              fileId: fileId as never,
              x: sx - w / 2,
              y: sy - h / 2,
              width: w,
              height: h,
            } as never,
          ]);
          added.push(el);
          sx += 24;
          sy += 24; // cascade multiple drops
        } catch (err) {
          useStore
            .getState()
            .notify(
              `Cannot insert ${basename(p)}: ${err instanceof Error ? err.message : err}`,
            );
        }
      }
      if (added.length) {
        a.updateScene({
          elements: [...a.getSceneElements(), ...(added as never[])],
        });
        a.updateScene({
          appState: {
            selectedElementIds: Object.fromEntries(
              (added as { id: string }[]).map((el) => [el.id, true]),
            ),
          } as never,
        });
      }
    };
    window.addEventListener("lumora:drop-images", onDrop);
    return () => window.removeEventListener("lumora:drop-images", onDrop);
  }, []);

  /** Open the LaTeX dialog; edits the selected formula if there is one. */
  const openLatex = () => {
    const a = api.current;
    const selected = a ? Object.keys(a.getAppState().selectedElementIds) : [];
    const el =
      selected.length === 1
        ? (a!.getSceneElements() as readonly ImageEl[]).find(
            (e) => e.id === selected[0],
          )
        : undefined;
    const tex = el?.fileId ? equations.current.get(el.fileId) : undefined;
    const last = (() => {
      try {
        return localStorage.getItem(LS_LATEX_COLOR);
      } catch {
        return null;
      }
    })();
    setLatex(
      tex !== undefined && el
        ? {
            tex,
            color: el.customData?.latexColor ?? DEFAULT_LATEX_COLOR,
            editId: el.id,
          }
        : { tex: "", color: last ?? DEFAULT_LATEX_COLOR },
    );
  };

  const insertLatex = async (tex: string, color: string, editId?: string) => {
    const a = api.current;
    if (!a || !tex.trim()) return;
    const st = a.getAppState();
    try {
      localStorage.setItem(LS_LATEX_COLOR, color);
    } catch {
      /* ignore */
    }
    const r = await texToSvg(tex, color);
    const fileId = newId();
    a.addFiles([
      {
        id: fileId as never,
        mimeType: "image/svg+xml",
        dataURL: r.dataURL as never,
        created: Date.now(),
      },
    ]);
    equations.current.set(fileId, tex);
    const els = a.getSceneElements();
    if (editId) {
      a.updateScene({
        elements: els.map((e) => {
          if (e.id !== editId) return e;
          // keep the formula's on-canvas height, adapt width to the new aspect ratio
          const h = e.height || r.height;
          const updated = {
            ...e,
            fileId,
            width: (r.width * h) / r.height,
            height: h,
            customData: { ...e.customData, latex: tex, latexColor: color },
            version: e.version + 1,
            versionNonce: Math.floor(Math.random() * 2 ** 31),
            updated: Date.now(),
          };
          return updated as unknown as typeof e;
        }),
      });
    } else {
      const zoom = st.zoom.value;
      const x = -st.scrollX + st.width / 2 / zoom - r.width / 2;
      const y = -st.scrollY + st.height / 2 / zoom - r.height / 2;
      const [img] = convertToExcalidrawElements([
        {
          type: "image",
          fileId: fileId as never,
          x,
          y,
          width: r.width,
          height: r.height,
          customData: { latex: tex, latexColor: color },
        } as never,
      ]);
      a.updateScene({ elements: [...els, img] });
      a.updateScene({
        appState: { selectedElementIds: { [img.id]: true } } as never,
      });
    }
  };

  /** Export the selection (or whole scene) as PNG / SVG / PDF, keeping the dark look you see. */
  const exportAs = async (fmt: "png" | "svg" | "pdf") => {
    setExportOpen(false);
    const a = api.current;
    if (!a) return;
    const st = a.getAppState();
    const all = a.getSceneElements().filter((e) => !e.isDeleted);
    const sel = all.filter((e) => st.selectedElementIds[e.id]);
    const elements = sel.length ? sel : all;
    if (!elements.length) {
      useStore.getState().notify("Nothing to export");
      return;
    }
    const stem = basename(path)
      .replace(/\.excalidraw(\.md|\.json)?$/i, "")
      .replace(/\.md$/i, "");
    const out = await saveDialog({
      defaultPath: `${dirname(path)}/${stem}${sel.length ? "-selection" : ""}.${fmt}`,
      filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
    });
    if (!out) return;
    // Excalidraw's exportWithDarkMode relies on a CSS filter that WebKit canvases and most
    // SVG viewers ignore (-> light, near-white output). Bake the on-screen colours in instead.
    const stBg = st.viewBackgroundColor;
    const appState = {
      ...st,
      viewBackgroundColor:
        stBg === "transparent"
          ? fmt === "pdf"
            ? "#0f1013"
            : "transparent"
          : toDisplay(stBg),
      exportBackground: true,
      exportWithDarkMode: false,
      exportEmbedScene: false,
    };
    const darkEls = (elements as typeof all).map((e) => ({
      ...e,
      strokeColor: toDisplay(e.strokeColor),
      backgroundColor: toDisplay(e.backgroundColor),
    })) as typeof all;
    const files = { ...a.getFiles() };
    // formula SVGs are inverted on screen too: re-render them in their displayed colour
    await Promise.all(
      (darkEls as readonly ImageEl[]).map(async (el) => {
        const tex = el.fileId ? equations.current.get(el.fileId) : undefined;
        if (!el.fileId || tex === undefined) return;
        try {
          const r = await texToSvg(
            tex,
            toDisplay(el.customData?.latexColor ?? DEFAULT_LATEX_COLOR),
          );
          files[el.fileId as keyof typeof files] = {
            ...files[el.fileId as keyof typeof files],
            dataURL: r.dataURL as never,
          };
        } catch {
          /* keep the stored image */
        }
      }),
    );
    try {
      if (fmt === "svg") {
        const svg = await exportToSvg({
          elements: darkEls,
          appState,
          files,
          exportPadding: 16,
        });
        await ipc.writeText(out, new XMLSerializer().serializeToString(svg));
      } else {
        const scale = 2; // retina-sharp
        const blob = await exportToBlob({
          elements: darkEls,
          appState,
          files,
          exportPadding: 16,
          mimeType: fmt === "png" ? "image/png" : "image/jpeg",
          quality: 0.92,
          getDimensions: (w: number, h: number) => ({
            width: w * scale,
            height: h * scale,
            scale,
          }),
        });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (fmt === "png") await ipc.writeBytes(out, bytes);
        else {
          const bmp = await createImageBitmap(blob);
          await ipc.jpegToPdf(out, bytes, bmp.width, bmp.height, scale);
          bmp.close();
        }
      }
      useStore.getState().notify(`Exported ${basename(out)}`);
    } catch (e) {
      useStore
        .getState()
        .notify(`Export failed: ${e instanceof Error ? e.message : e}`);
    }
  };

  if (!scene) return <div className="loading">Loading drawing…</div>;

  return (
    <div className={"excali" + (hideProps ? " no-props" : "")}>
      <Excalidraw
        key={path + ":" + loadRev}
        theme="dark"
        excalidrawAPI={(a) => {
          api.current = a;
        }}
        initialData={{
          elements: scene.elements,
          appState: {
            ...scene.appState,
            theme: "dark",
            viewBackgroundColor:
              scene.appState.viewBackgroundColor ?? "#0f1013",
          },
          files: scene.files,
          scrollToContent: true,
        }}
        UIOptions={{
          canvasActions: {
            loadScene: false,
            saveToActiveFile: false,
            toggleTheme: false,
          },
        }}
        renderTopRightUI={() => (
          <div className="excali-actions">
            <div style={{ position: "relative" }}>
              <button
                className={"excali-btn" + (exportOpen ? " on" : "")}
                title="Export PNG / SVG / PDF (selection or all)"
                onClick={() => setExportOpen((o) => !o)}
              >
                <I.download />
              </button>
              {exportOpen && (
                <div
                  className="excali-menu"
                  onMouseLeave={() => setExportOpen(false)}
                >
                  <button onClick={() => exportAs("png")}>PNG image</button>
                  <button onClick={() => exportAs("svg")}>SVG vector</button>
                  <button onClick={() => exportAs("pdf")}>PDF document</button>
                </div>
              )}
            </div>
            <div style={{ position: "relative" }}>
              <button
                className={"excali-btn" + (bgOpen ? " on" : "")}
                title="Canvas background"
                onClick={() => setBgOpen((o) => !o)}
              >
                <span
                  className="excali-bgdot"
                  style={{
                    background:
                      bg === "transparent" ? "#0f1013" : toDisplay(bg),
                  }}
                />
              </button>
              {bgOpen && (
                <div
                  className="excali-menu excali-colors"
                  onMouseLeave={() => setBgOpen(false)}
                >
                  <div className="excali-menu-title">Canvas background</div>
                  <ColorRow
                    colors={BG_COLORS}
                    value={bg}
                    onPick={(c) => {
                      setBg(c);
                      api.current?.updateScene({
                        appState: { viewBackgroundColor: c } as never,
                      });
                    }}
                  />
                </div>
              )}
            </div>
            <button
              className="excali-btn"
              title="Insert / edit LaTeX formula (⌘⇧M)"
              onClick={openLatex}
            >
              <span
                style={{
                  fontFamily: "serif",
                  fontStyle: "italic",
                  fontWeight: 600,
                }}
              >
                ∑x
              </span>
            </button>
            <button
              className={"excali-btn" + (hideProps ? "" : " on")}
              title="Show / hide style panel (⌘.)"
              onClick={toggleProps}
            >
              <I.sidebar />
            </button>
          </div>
        )}
        onChange={(elements, appState, files) => {
          // pan/zoom/selection fire onChange with the same elements array: skip the O(n) version scan
          const bgChanged = appState.viewBackgroundColor !== lastBg.current;
          if (elements === lastElements.current && !bgChanged) return;
          lastElements.current = elements;
          const v = getSceneVersion(elements);
          if (v === version.current && !bgChanged) return; // selection/scroll only -> nothing to save
          version.current = v;
          if (bgChanged) {
            lastBg.current = appState.viewBackgroundColor;
            setBg(appState.viewBackgroundColor);
          }
          useStore.getState().setDirty(path, true);
          pending.current = [elements, appState, files];
          persist(elements, appState, files);
        }}
      />
      {latex && (
        <LatexDialog
          initial={latex.tex}
          initialColor={latex.color}
          editing={!!latex.editId}
          onClose={() => setLatex(null)}
          onSubmit={async (tex, color) => {
            try {
              await insertLatex(tex, color, latex.editId);
              setLatex(null);
            } catch (e) {
              useStore
                .getState()
                .notify(`LaTeX: ${e instanceof Error ? e.message : e}`);
            }
          }}
        />
      )}
    </div>
  );
}

/** Swatches + custom picker. Values are stored scene colours; they are shown as they appear on the dark canvas. */
function ColorRow({
  colors,
  value,
  onPick,
}: {
  colors: string[];
  value: string;
  onPick: (stored: string) => void;
}) {
  const custom = !colors.includes(value);
  return (
    <div className="color-row">
      {colors.map((c) => (
        <button
          key={c}
          className={
            "swatch" +
            (c === value ? " on" : "") +
            (c === "transparent" ? " clear" : "")
          }
          title={c === "transparent" ? "Lumora background" : toDisplay(c)}
          style={{ background: c === "transparent" ? "#0f1013" : toDisplay(c) }}
          onClick={() => onPick(c)}
        />
      ))}
      <label
        className={"swatch custom" + (custom ? " on" : "")}
        title="Custom colour"
        style={
          custom && value !== "transparent"
            ? { background: toDisplay(value) }
            : undefined
        }
      >
        <input
          type="color"
          value={value === "transparent" ? "#0f1013" : toDisplay(value)}
          onChange={(e) => onPick(toStored(e.target.value))}
        />
      </label>
    </div>
  );
}

function LatexDialog({
  initial,
  initialColor,
  editing,
  onClose,
  onSubmit,
}: {
  initial: string;
  initialColor: string;
  editing: boolean;
  onClose: () => void;
  onSubmit: (tex: string, color: string) => void;
}) {
  const [tex, setTex] = useState(initial);
  const [color, setColor] = useState(initialColor);
  const [preview, setPreview] = useState<{ svg?: string; err?: string }>({});
  const ta = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ta.current?.focus();
    ta.current?.select();
  }, []);

  // live preview, debounced so MathJax isn't run on every keystroke
  useEffect(() => {
    if (!tex.trim()) {
      setPreview({});
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      texToSvg(tex, toDisplay(color)).then(
        (r) => live && setPreview({ svg: r.dataURL }),
        (e) =>
          live &&
          setPreview({ err: e instanceof Error ? e.message : String(e) }),
      );
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [tex, color]);

  return (
    <div
      className="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="palette latex-dialog"
        onKeyDown={(e) => {
          e.stopPropagation(); // keep Excalidraw shortcuts out of the textarea
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey))
            onSubmit(tex, color);
        }}
      >
        <div className="latex-head">
          {editing ? "Edit formula" : "Insert LaTeX formula"}
        </div>
        <textarea
          ref={ta}
          value={tex}
          spellCheck={false}
          placeholder={
            "e.g.  \\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}"
          }
          onChange={(e) => setTex(e.target.value)}
        />
        <div className="latex-colors">
          <span>Colour</span>
          <ColorRow colors={LATEX_COLORS} value={color} onPick={setColor} />
        </div>
        <div className="latex-preview">
          {preview.svg ? (
            <img src={preview.svg} alt="" />
          ) : (
            <span className={preview.err ? "err" : ""}>
              {preview.err ?? "Preview"}
            </span>
          )}
        </div>
        <div className="latex-foot">
          <span className="kbd">⌘↵</span>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!tex.trim() || !!preview.err}
            onClick={() => onSubmit(tex, color)}
          >
            {editing ? "Update" : "Insert"}
          </button>
        </div>
      </div>
    </div>
  );
}
