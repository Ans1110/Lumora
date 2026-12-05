/**
 * Obsidian-style live preview for CodeMirror 6.
 *
 * Markdown syntax (#, **, `, [](), ![]() ...) is hidden on lines the cursor is NOT on and
 * rendered as styling/widgets; move into a line and the raw source appears for editing.
 * Only the visible viewport is decorated, so cost is independent of document size.
 */
import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Range, StateField } from "@codemirror/state";
import {
  Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType,
} from "@codemirror/view";
import { fileUrl, isExternal, resolvePath } from "../lib/ipc";

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string) { super(); }
  eq(o: ImageWidget) { return o.src === this.src && o.alt === this.alt; }
  toDOM() {
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    img.className = "cm-md-img";
    img.loading = "lazy";
    img.decoding = "async";
    return img;
  }
  ignoreEvent() { return false; }
}

class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const d = document.createElement("span"); d.className = "cm-md-hr"; return d; }
}

class BulletWidget extends WidgetType {
  constructor(readonly ordered: string | null) { super(); }
  eq(o: BulletWidget) { return o.ordered === this.ordered; }
  toDOM() {
    const s = document.createElement("span");
    s.className = this.ordered ? "cm-md-ol" : "cm-md-bullet";
    s.textContent = this.ordered ?? "•";
    return s;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) { super(); }
  eq(o: CheckboxWidget) { return o.checked === this.checked && o.pos === this.pos; }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.className = "cm-md-check";
    box.onmousedown = (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? " " : "x" } });
    };
    return box;
  }
  ignoreEvent() { return true; }
}

const hide = Decoration.replace({});
const line = (cls: string) => Decoration.line({ class: cls });
const mark = (cls: string) => Decoration.mark({ class: cls });

const HEADINGS: Record<string, string> = {
  ATXHeading1: "cm-h1", ATXHeading2: "cm-h2", ATXHeading3: "cm-h3",
  ATXHeading4: "cm-h4", ATXHeading5: "cm-h5", ATXHeading6: "cm-h6",
  SetextHeading1: "cm-h1", SetextHeading2: "cm-h2",
};

function activeLines(state: EditorState): Set<number> {
  const s = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let i = a; i <= b; i++) s.add(i);
  }
  return s;
}

function build(view: EditorView, docPath: () => string): DecorationSet {
  const { state } = view;
  const doc = state.doc;
  const active = view.hasFocus ? activeLines(state) : new Set<number>();
  const isActive = (from: number, to = from) => {
    const a = doc.lineAt(from).number;
    const b = doc.lineAt(to).number;
    for (let i = a; i <= b; i++) if (active.has(i)) return true;
    return false;
  };
  const out: Range<Decoration>[] = [];

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from, to,
      enter: (n) => {
        const name = n.name;

        if (HEADINGS[name]) {
          out.push(line(HEADINGS[name]).range(doc.lineAt(n.from).from));
          return;
        }
        switch (name) {
          case "HeaderMark": {
            if (isActive(n.from)) return;
            // "## " -> hide marks plus the following space
            const next = doc.sliceString(n.to, n.to + 1);
            const parent = n.node.parent?.name ?? "";
            if (parent.startsWith("SetextHeading")) out.push(hide.range(n.from, n.to));
            else out.push(hide.range(n.from, next === " " ? n.to + 1 : n.to));
            return;
          }
          case "EmphasisMark":
          case "StrikethroughMark":
          case "CodeMark": {
            const parent = n.node.parent;
            if (!parent || parent.name === "FencedCode") return;
            if (!isActive(parent.from, parent.to)) out.push(hide.range(n.from, n.to));
            return;
          }
          case "InlineCode":
            out.push(mark("cm-md-code").range(n.from, n.to));
            return;
          case "Link": {
            if (isActive(n.from, n.to)) { out.push(mark("cm-md-link-src").range(n.from, n.to)); return; }
            const node = n.node;
            const marks = node.getChildren("LinkMark");
            const url = node.getChild("URL");
            if (marks.length >= 2) {
              const textFrom = marks[0].to, textTo = marks[1].from;
              const href = url ? doc.sliceString(url.from, url.to) : "";
              out.push(hide.range(n.from, textFrom));
              if (textTo > textFrom)
                out.push(Decoration.mark({ class: "cm-md-link", attributes: { "data-href": href, title: href + "  (⌘-click)" } }).range(textFrom, textTo));
              out.push(hide.range(textTo, n.to));
            }
            return false;
          }
          case "Image": {
            if (isActive(n.from, n.to)) return;
            const node = n.node;
            const url = node.getChild("URL");
            if (!url) return;
            const raw = doc.sliceString(url.from, url.to).replace(/^<|>$/g, "").split(/\s+/)[0];
            const marks = node.getChildren("LinkMark");
            const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : "";
            const src = isExternal(raw) ? raw : fileUrl(resolvePath(docPath(), raw));
            out.push(Decoration.replace({ widget: new ImageWidget(src, alt) }).range(n.from, n.to));
            return false;
          }
          case "HorizontalRule":
            if (!isActive(n.from)) out.push(Decoration.replace({ widget: new HrWidget() }).range(n.from, n.to));
            return;
          case "Blockquote": {
            for (let p = n.from; p <= n.to; ) {
              const l = doc.lineAt(p);
              out.push(line("cm-md-quote").range(l.from));
              p = l.to + 1;
            }
            return;
          }
          case "QuoteMark": {
            if (isActive(n.from)) return;
            const next = doc.sliceString(n.to, n.to + 1);
            out.push(hide.range(n.from, next === " " ? n.to + 1 : n.to));
            return;
          }
          case "FencedCode":
          case "CodeBlock": {
            const first = doc.lineAt(n.from).number;
            const last = doc.lineAt(n.to).number;
            const editing = isActive(n.from, n.to);
            for (let i = first; i <= last; i++) {
              const l = doc.line(i);
              const edge = name === "FencedCode" && (i === first || i === last);
              let cls = "cm-md-codeblock";
              if (i === first) cls += " cm-md-codeblock-first";
              if (i === last) cls += " cm-md-codeblock-last";
              if (edge && !editing) cls += " cm-md-fence";
              out.push(line(cls).range(l.from));
            }
            return false; // language highlighting still applies via the nested parser
          }
          case "ListMark": {
            if (isActive(n.from)) return;
            const parent = n.node.parent; // ListItem
            const task = parent?.getChild("Task");
            const txt = doc.sliceString(n.from, n.to);
            if (task) {
              // "- [ ] " → hide the dash; the TaskMarker becomes a checkbox
              out.push(hide.range(n.from, Math.min(n.to + 1, task.from)));
              return;
            }
            if (/^[-*+]$/.test(txt)) out.push(Decoration.replace({ widget: new BulletWidget(null) }).range(n.from, n.to));
            return;
          }
          case "TaskMarker": {
            if (isActive(n.from)) return;
            const checked = /x/i.test(doc.sliceString(n.from, n.to));
            out.push(Decoration.replace({ widget: new CheckboxWidget(checked, n.from) }).range(n.from, n.to));
            if (checked) {
              const l = doc.lineAt(n.from);
              if (n.to + 1 < l.to) out.push(mark("cm-md-done").range(n.to + 1, l.to));
            }
            return;
          }
          case "Table": {
            if (!selectionTouches(state, n.from, n.to)) return false; // rendered as a widget by tableField
            const first = doc.lineAt(n.from).number;
            const last = doc.lineAt(n.to).number;
            for (let i = first; i <= last; i++) out.push(line(i === first ? "cm-md-table cm-md-thead" : "cm-md-table").range(doc.line(i).from));
            return;
          }
          case "HTMLTag":
          case "Comment":
            out.push(mark("cm-md-html").range(n.from, n.to));
            return;
        }
      },
    });
  }
  return Decoration.set(out, true);
}

// ---------------------------------------------------------------------------------------------
// Tables: a multi-line block widget must come from a StateField (view plugins can't replace line
// breaks). When the selection enters the table, the raw Markdown comes back for editing.
// ---------------------------------------------------------------------------------------------

function selectionTouches(state: EditorState, from: number, to: number) {
  return state.selection.ranges.some((r) => r.to >= from && r.from <= to);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Minimal inline Markdown for table cells (code, bold, italic, strike, links). */
function inline(src: string): string {
  const codes: string[] = [];
  let s = src.replace(/`([^`]+)`/g, (_m, c: string) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s)
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, (_m, p, a) => `${p}<em>${a}</em>`)
    .replace(/(^|\W)_(?!\s)(.+?)_(?=\W|$)/g, (_m, p, a) => `${p}<em>${a}</em>`)
    .replace(/~~(.+?)~~/g, "<del>$1</del>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '<span class="cm-md-link" data-href="$2">$1</span>');
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => `<code>${esc(codes[+i])}</code>`);
}

interface Cell { text: string; off: number }
/** Split a GFM table row on unescaped pipes, remembering each cell's offset in the source. */
function splitRow(line: string, lineOff: number): Cell[] {
  const cells: Cell[] = [];
  let start = 0, i = 0;
  const trimmed = line.replace(/\s+$/, "");
  if (trimmed.startsWith("|")) { start = 1; i = 1; } else if (/^\s+\|/.test(trimmed)) { start = trimmed.indexOf("|") + 1; i = start; }
  for (; i <= trimmed.length; i++) {
    const ch = trimmed[i];
    if (i === trimmed.length || (ch === "|" && trimmed[i - 1] !== "\\")) {
      if (i === trimmed.length && start === i) break; // trailing pipe
      const raw = trimmed.slice(start, i);
      const lead = raw.length - raw.trimStart().length;
      cells.push({ text: raw.trim().replace(/\\\|/g, "|"), off: lineOff + start + lead });
      start = i + 1;
    }
  }
  return cells;
}

class TableWidget extends WidgetType {
  constructor(readonly src: string) { super(); }
  eq(o: TableWidget) { return o.src === this.src; }
  get estimatedHeight() { return this.src.split("\n").length * 33; }
  toDOM(view: EditorView) {
    const lines = this.src.split("\n");
    const offsets: number[] = [];
    let acc = 0;
    for (const l of lines) { offsets.push(acc); acc += l.length + 1; }
    const aligns = splitRow(lines[1] ?? "", 0).map((c) =>
      /^:-+:$/.test(c.text) ? "center" : /^-+:$/.test(c.text) ? "right" : /^:-+$/.test(c.text) ? "left" : "");
    const row = (i: number, tag: "th" | "td") =>
      "<tr>" + splitRow(lines[i], offsets[i]).map((c, k) =>
        `<${tag} data-off="${c.off}"${aligns[k] ? ` style="text-align:${aligns[k]}"` : ""}>${inline(c.text) || "&nbsp;"}</${tag}>`).join("") + "</tr>";
    let html = `<table><thead>${row(0, "th")}</thead><tbody>`;
    for (let i = 2; i < lines.length; i++) if (lines[i].trim()) html += row(i, "td");
    html += "</tbody></table>";

    const wrap = document.createElement("div");
    wrap.className = "cm-md-tablewrap";
    wrap.innerHTML = html;
    // click a cell -> caret lands in that cell's source so editing feels direct
    wrap.addEventListener("mousedown", (e) => {
      const link = (e.target as HTMLElement).closest<HTMLElement>(".cm-md-link");
      if (link && (e.metaKey || e.ctrlKey)) return; // handled by the link handler
      e.preventDefault();
      const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-off]");
      const base = view.posAtDOM(wrap);
      view.dispatch({ selection: { anchor: base + Number(cell?.dataset.off ?? 0) } });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent(e: Event) { return e.type === "mousedown"; }
}

function buildTables(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name === "Table") {
        const from = state.doc.lineAt(n.from).from;
        const to = state.doc.lineAt(n.to).to;
        if (!selectionTouches(state, from, to)) {
          out.push(Decoration.replace({ widget: new TableWidget(state.doc.sliceString(from, to)), block: true }).range(from, to));
        }
        return false;
      }
      // tables never live inside these -> skip their subtrees
      if (n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "Paragraph" || n.name.startsWith("ATXHeading")) return false;
    },
  });
  return Decoration.set(out, true);
}

const tableField = StateField.define<DecorationSet>({
  create: buildTables,
  update(deco, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return buildTables(tr.state);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function livePreview(docPath: () => string) {
  return [
    tableField,
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        constructor(view: EditorView) { this.decorations = build(view, docPath); }
        update(u: ViewUpdate) {
          if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged
            || syntaxTree(u.startState) !== syntaxTree(u.state)) {
            this.decorations = build(u.view, docPath);
          }
        }
      },
      { decorations: (v) => v.decorations },
    ),
    // ⌘-click opens links: external → browser, relative → inside Lumora
    EditorView.domEventHandlers({
      mousedown(e) {
        const el = (e.target as HTMLElement).closest<HTMLElement>(".cm-md-link");
        if (!el || !(e.metaKey || e.ctrlKey)) return false;
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("lumora:open-link", { detail: { href: el.dataset.href, from: docPath() } }));
        return true;
      },
    }),
    livePreviewTheme,
  ];
}

const livePreviewTheme = EditorView.baseTheme({
  ".cm-line.cm-h1": { fontSize: "1.9em", lineHeight: "1.4", paddingTop: ".5em" },
  ".cm-line.cm-h2": { fontSize: "1.55em", lineHeight: "1.4", paddingTop: ".4em" },
  ".cm-line.cm-h3": { fontSize: "1.3em", paddingTop: ".3em" },
  ".cm-line.cm-h4": { fontSize: "1.12em" },
  ".cm-md-code": { background: "var(--code-bg)", borderRadius: "4px", padding: "1px 3px", fontSize: ".88em" },
  ".cm-md-link": { color: "var(--accent)", textDecoration: "underline", textDecorationColor: "rgba(130,170,255,.35)", textUnderlineOffset: "3px", cursor: "pointer" },
  ".cm-md-link-src": { color: "var(--fg-dim)" },
  ".cm-md-img": { maxWidth: "100%", maxHeight: "480px", borderRadius: "6px", display: "inline-block", verticalAlign: "middle", margin: "4px 0" },
  ".cm-md-hr": { display: "inline-block", width: "100%", height: "1px", background: "var(--border)", verticalAlign: "middle" },
  ".cm-line.cm-md-quote": { borderLeft: "3px solid var(--purple)", paddingLeft: "14px !important", background: "rgba(192,153,255,.05)", color: "var(--fg-dim)" },
  ".cm-line.cm-md-codeblock": { fontFamily: "var(--mono)", fontSize: ".87em", background: "var(--code-bg)", padding: "0 14px !important" },
  ".cm-line.cm-md-codeblock-first": { borderRadius: "8px 8px 0 0", paddingTop: "6px !important" },
  ".cm-line.cm-md-codeblock-last": { borderRadius: "0 0 8px 8px", paddingBottom: "6px !important" },
  ".cm-line.cm-md-fence": { color: "var(--muted)", fontSize: ".73em" },
  ".cm-md-bullet": { color: "var(--accent)", fontWeight: "700", padding: "0 4px 0 2px" },
  ".cm-md-check": { margin: "0 6px 0 0", verticalAlign: "middle", accentColor: "var(--accent)", cursor: "pointer" },
  ".cm-md-done": { color: "var(--muted)", textDecoration: "line-through" },
  ".cm-md-tablewrap": { overflowX: "auto", padding: "6px 0 10px", fontFamily: "var(--sans)" },
  ".cm-md-tablewrap table": { borderCollapse: "collapse", fontSize: ".93em", lineHeight: "1.5" },
  ".cm-md-tablewrap th, .cm-md-tablewrap td": { border: "1px solid var(--border)", padding: "6px 12px", verticalAlign: "top", cursor: "text" },
  ".cm-md-tablewrap th": { background: "rgba(130,170,255,.08)", color: "var(--cyan)", fontWeight: "600", textAlign: "left" },
  ".cm-md-tablewrap tbody tr:nth-child(even) td": { background: "rgba(130,139,184,.04)" },
  ".cm-md-tablewrap strong": { color: "var(--orange)" },
  ".cm-md-tablewrap em": { color: "var(--pink)" },
  ".cm-md-tablewrap code": { fontFamily: "var(--mono)", fontSize: ".88em", background: "var(--code-bg)", padding: "1px 4px", borderRadius: "4px", color: "var(--orange)" },
  ".cm-line.cm-md-table": { fontFamily: "var(--mono)", fontSize: ".87em", whiteSpace: "pre" },
  ".cm-line.cm-md-thead": { color: "var(--cyan)", fontWeight: "600" },
  ".cm-md-html": { color: "var(--muted)", fontFamily: "var(--mono)", fontSize: ".9em" },
});
