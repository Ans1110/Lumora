import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

/** Moonlight palette for CodeMirror; background stays transparent so the window blur shows. */
export const moonTheme = EditorView.theme(
  {
    "&": { color: "var(--fg)", backgroundColor: "transparent", height: "100%", fontSize: "calc(15px * var(--md-zoom, 1))" },
    ".cm-scroller": { fontFamily: "var(--sans)", lineHeight: "1.7", overflow: "auto" },
    ".cm-content": { maxWidth: "calc(860px * var(--md-zoom, 1))", margin: "0 auto", padding: "28px 48px 40vh", caretColor: "var(--pink)" },
    "&.cm-focused": { outline: "none" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--pink)", borderLeftWidth: "2px" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection":
      { backgroundColor: "var(--sel) !important" },
    ".cm-activeLine": { backgroundColor: "transparent" },
    ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--muted)" },
    ".cm-panels": { backgroundColor: "var(--bg-raised)", color: "var(--fg)", backdropFilter: "blur(20px)" },
    ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
    ".cm-search input, .cm-search button": { fontSize: "12px" },
    ".cm-searchMatch": { backgroundColor: "rgba(255,199,119,.25)", outline: "1px solid rgba(255,199,119,.5)" },
    ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "rgba(255,150,108,.4)" },
    ".cm-selectionMatch": { backgroundColor: "rgba(130,170,255,.12)" },
    ".cm-matchingBracket": { backgroundColor: "rgba(130,170,255,.2)", outline: "none" },
    ".cm-tooltip": { backgroundColor: "var(--bg-raised)", border: "1px solid var(--border)", backdropFilter: "blur(20px)" },
    ".cm-foldPlaceholder": { backgroundColor: "var(--bg-raised)", border: "none", color: "var(--fg-dim)" },
  },
  { dark: true },
);

/** Source/code mode: monospace. */
export const codeFont = EditorView.theme({
  ".cm-scroller": { fontFamily: "var(--mono)", fontSize: "calc(13px * var(--md-zoom, 1))", lineHeight: "1.6" },
  ".cm-content": { maxWidth: "none", margin: "0", padding: "16px 0 40vh" },
});

export const moonHighlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: t.keyword, color: "#c099ff" },
    { tag: [t.controlKeyword, t.moduleKeyword], color: "#c099ff", fontStyle: "italic" },
    { tag: [t.name, t.deleted, t.character, t.macroName], color: "#c8d3f5" },
    { tag: [t.propertyName], color: "#4fd6be" },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: "#82aaff" },
    { tag: [t.color, t.constant(t.name), t.standard(t.name)], color: "#ff966c" },
    { tag: [t.definition(t.name), t.separator], color: "#c8d3f5" },
    { tag: [t.typeName, t.className, t.changed, t.annotation, t.self, t.namespace], color: "#ffc777" },
    { tag: [t.number, t.bool, t.null, t.atom], color: "#ff966c" },
    { tag: [t.operator, t.operatorKeyword], color: "#86e1fc" },
    { tag: [t.url, t.escape, t.regexp, t.special(t.string)], color: "#b4f9f8" },
    { tag: [t.meta, t.comment], color: "#7a88cf", fontStyle: "italic" },
    { tag: [t.string, t.inserted], color: "#c3e88d" },
    { tag: t.tagName, color: "#ff757f" },
    { tag: t.attributeName, color: "#ffc777" },
    { tag: t.invalid, color: "#ff5370" },
    // markdown
    { tag: t.heading1, color: "#82aaff", fontWeight: "700" },
    { tag: t.heading2, color: "#c099ff", fontWeight: "700" },
    { tag: t.heading3, color: "#86e1fc", fontWeight: "650" },
    { tag: [t.heading4, t.heading5, t.heading6], color: "#4fd6be", fontWeight: "600" },
    { tag: t.strong, fontWeight: "700", color: "#ff966c" },
    { tag: t.emphasis, fontStyle: "italic", color: "#fca7ea" },
    { tag: t.strikethrough, textDecoration: "line-through", color: "#828bb8" },
    { tag: t.link, color: "#82aaff" },
    { tag: t.monospace, fontFamily: "var(--mono)", color: "#ff966c" },
    { tag: t.quote, color: "#a9b8e8", fontStyle: "italic" },
    { tag: t.processingInstruction, color: "#636da6" },
    { tag: t.contentSeparator, color: "#636da6" },
  ]),
);
