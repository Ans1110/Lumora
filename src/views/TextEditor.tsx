import { useEffect, useRef } from "react";
import { Annotation, Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  EditorView, keymap, drawSelection, highlightActiveLine, lineNumbers, highlightSpecialChars,
  rectangularSelection, crosshairCursor, dropCursor,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput, foldGutter, foldKeymap, LanguageDescription } from "@codemirror/language";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { moonTheme, moonHighlight, codeFont } from "../editor/theme";
import { livePreview } from "../editor/livePreview";
import { loadDoc, updateDoc, saveDoc, peekDoc } from "../lib/docs";
import { basename, debounce } from "../lib/ipc";
import { useStore } from "../store";
import { editorStates as states } from "../editor/states";


const fromDisk = Annotation.define<boolean>();

/** Swapping between two identical keyframe names restarts the caret animation, so the caret is
 *  solid while you type/move and only starts blinking/expanding once you pause (VS Code feel). */
const caretRestart = EditorView.updateListener.of((u) => {
  if (!u.selectionSet && !u.docChanged && !u.focusChanged) return;
  const d = u.view.dom;
  const a = d.classList.contains("lm-caret-a");
  d.classList.toggle("lm-caret-a", !a);
  d.classList.toggle("lm-caret-b", a);
});
const modeComp = new Compartment();
const langComp = new Compartment();

type Mode = "live" | "source" | "code";

function modeExt(mode: Mode, path: () => string): Extension {
  if (mode === "live") return [livePreview(path), EditorView.lineWrapping];
  if (mode === "source") return [EditorView.lineWrapping, codeFont];
  return [lineNumbers(), foldGutter(), highlightActiveLine(), codeFont];
}

async function langFor(path: string): Promise<Extension> {
  const d = LanguageDescription.matchFilename(languages, basename(path));
  return d ? await d.load() : [];
}

export default function TextEditor({ path, mode }: { path: string; mode: Mode }) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;

  useEffect(() => {
    let disposed = false;
    let view: EditorView | null = null;
    const writeNow = () => {
      if (!view) return Promise.resolve();
      updateDoc(path, view.state.doc.toString());
      return saveDoc(path).catch((e) => useStore.getState().notify(`Save failed: ${e}`));
    };
    const save = debounce(() => { writeNow(); }, 700);
    // close/quit guard asks every editor to write pending edits now
    const onFlush = (e: Event) => { save.cancel(); (e as CustomEvent<Promise<unknown>[]>).detail.push(writeNow()); };
    window.addEventListener("lumora:flush", onFlush);

    (async () => {
      const text = await loadDoc(path).catch((e) => {
        useStore.getState().notify(`Cannot open: ${e}`);
        return null;
      });
      if (disposed || text === null || !host.current) return;
      let saved = states.get(path);
      // file was reloaded from disk while this tab was in the background -> start fresh
      if (saved && saved.state.doc.toString() !== text) saved = undefined;
      const isMd = mode !== "code";
      const state = saved?.state ?? EditorState.create({
        doc: text,
        extensions: [
          highlightSpecialChars(), history(), drawSelection(), dropCursor(),
          EditorState.allowMultipleSelections.of(true), indentOnInput(), bracketMatching(),
          rectangularSelection(), crosshairCursor(), highlightSelectionMatches(),
          keymap.of([
            { key: "Mod-s", run: () => { save.flush(); return true; } },
            indentWithTab, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap,
          ]),
          moonTheme, moonHighlight,
          langComp.of(isMd ? markdown({ base: markdownLanguage, codeLanguages: languages }) : []),
          modeComp.of(modeExt(mode, () => pathRef.current)),
          caretRestart,
          EditorView.updateListener.of((u) => {
            if (!u.docChanged || u.transactions.some((t) => t.annotation(fromDisk))) return;
            useStore.getState().setDirty(pathRef.current, true);
            save();
          }),
        ],
      });
      view = new EditorView({ state, parent: host.current });
      viewRef.current = view;
      if (saved) requestAnimationFrame(() => view && (view.scrollDOM.scrollTop = saved.scroll));
      else view.focus();
      if (!isMd) {
        const lang = await langFor(path);
        if (!disposed && view) view.dispatch({ effects: langComp.reconfigure(lang) });
      }
    })();

    // text zoom changes line heights -> CodeMirror must re-measure
    const unsubZoom = useStore.subscribe((s, prev) => { if (s.mdZoom !== prev.mdZoom) view?.requestMeasure(); });

    // App reloads the buffer when the file changes on disk; mirror it into the editor
    const unsub = useStore.subscribe((s, prev) => {
      if (s.diskTick[path] === prev.diskTick[path] || !view) return;
      const text = peekDoc(path);
      if (text === undefined || text === view.state.doc.toString()) return;
      save.cancel();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, annotations: fromDisk.of(true) });
      useStore.getState().setDirty(path, false);
    });

    return () => {
      disposed = true;
      window.removeEventListener("lumora:flush", onFlush);
      unsub();
      unsubZoom();
      if (view) {
        save.flush(); // never lose edits when switching tabs / closing
        states.set(path, { state: view.state, scroll: view.scrollDOM.scrollTop });
        view.destroy();
      }
      viewRef.current = null;
      view = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: modeComp.reconfigure(modeExt(mode, () => pathRef.current)) });
  }, [mode]);

  return <div ref={host} style={{ flex: 1, minHeight: 0, overflow: "hidden", userSelect: "text", cursor: "text" }} />;
}
