import { useEffect, useRef } from "react";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { moonTheme, moonHighlight, codeFont } from "../editor/theme";

/** Side-by-side diff; lazy chunk, created on demand and destroyed with the modal. */
export default function DiffView({ a, b, md }: { a: string; b: string; md: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ext = [
      EditorView.editable.of(false), EditorState.readOnly.of(true), EditorView.lineWrapping,
      moonTheme, codeFont, moonHighlight, md ? markdown() : [],
      EditorView.theme({ ".cm-changedLine": { backgroundColor: "rgba(130,170,255,.06) !important" },
        ".cm-deletedChunk": { backgroundColor: "rgba(255,117,127,.10) !important" },
        ".cm-changedText": { background: "rgba(195,232,141,.25) !important" },
        "&.cm-merge-a .cm-changedText": { background: "rgba(255,117,127,.28) !important" },
        "&.cm-merge-b .cm-changedText": { background: "rgba(195,232,141,.25) !important" } }),
    ];
    const mv = new MergeView({
      a: { doc: a, extensions: ext },
      b: { doc: b, extensions: ext },
      parent: host.current!,
      collapseUnchanged: { margin: 3, minSize: 6 },
      gutter: true,
    });
    return () => mv.destroy();
  }, [a, b, md]);
  return <div ref={host} style={{ height: "100%", overflow: "auto", userSelect: "text" }} />;
}
