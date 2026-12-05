/**
 * Obsidian Excalidraw-plugin format (`*.excalidraw.md`): a Markdown note whose
 * `## Drawing` section holds the scene as ```json or LZ-compressed ```compressed-json.
 * We read it, and write it back in the same shape so Obsidian keeps opening it.
 */
import LZString from "lz-string";

export interface ObsidianDrawing {
  scene: Record<string, unknown>;
  compressed: boolean;
  /** fileId -> link target, from the `## Embedded Files` section */
  embedded: { id: string; link: string }[];
  /** fileId -> LaTeX source (`id: $$tex$$` lines) */
  equations: Map<string, string>;
}

const DRAWING = /(##\s*Drawing\s*\n```)(compressed-json|json)\n([\s\S]*?)\n```/;
// section bodies end at the next line that starts with %% or a heading (m-flag ^), or at end of text
const TEXT_SECTION = /(##\s*Text Elements[ \t]*\n)([\s\S]*?)(?=^%%|^#{1,2}\s|(?![\s\S]))/m;

export { isObsidianExcalidraw } from "./obsidianDetect";

export function parseObsidian(text: string): ObsidianDrawing {
  const embedded = parseEmbedded(text);
  const equations = parseEquations(text);
  const m = text.match(DRAWING);
  if (!m) return { scene: {}, compressed: true, embedded, equations };
  const compressed = m[2] === "compressed-json";
  const body = compressed ? LZString.decompressFromBase64(m[3].replace(/\s+/g, "")) ?? "" : m[3];
  try {
    return { scene: body.trim() ? JSON.parse(body) : {}, compressed, embedded, equations };
  } catch {
    throw new Error("Drawing data in this note is corrupt");
  }
}

const EMBED_SECTION = /(##\s*Embedded Files[ \t]*\n)([\s\S]*?)(?=^%%|^#{1,2}\s|(?![\s\S]))/m;
const EQUATION = /^([\w-]+):\s*\$\$([\s\S]*?)\$\$[ \t]*\n?/gm;

function parseEquations(text: string) {
  const sec = text.match(EMBED_SECTION);
  const map = new Map<string, string>();
  if (sec) for (const m of sec[2].matchAll(EQUATION)) map.set(m[1], m[2].trim());
  return map;
}

/** Rewrite the equation lines of `## Embedded Files`, keep existing image links, append new ones. */
function writeEquations(text: string, equations: Map<string, string>, newLinks: Map<string, string>) {
  const existing = new Set(parseEmbedded(text).map((e) => e.id));
  const linkLines = [...newLinks].filter(([id]) => !existing.has(id)).map(([id, link]) => `${id}: [[${link}]]\n\n`).join("");
  const lines = linkLines + [...equations].map(([id, tex]) => `${id}: $$${tex}$$\n\n`).join("");
  const sec = text.match(EMBED_SECTION);
  if (sec) {
    const rest = sec[2].replace(EQUATION, "").replace(/\n{3,}/g, "\n\n").trim();
    return text.replace(EMBED_SECTION, (_a, head: string) => head + (rest ? rest + "\n\n" : "") + lines);
  }
  if (!lines) return text;
  const at = text.search(/(%%\s*\n)?##\s*Drawing/);
  const block = `## Embedded Files\n${lines}`;
  return at < 0 ? `${text.trimEnd()}\n\n${block}` : text.slice(0, at) + block + text.slice(at);
}

function parseEmbedded(text: string) {
  const sec = text.match(EMBED_SECTION);
  if (!sec) return [];
  const out: { id: string; link: string }[] = [];
  for (const line of sec[2].split("\n")) {
    // "<id>: [[file.png]]"  or  "<id>: [alias](path/file.png)"
    const hit = line.match(/^([\w-]+):\s*!?\[\[([^\]|#]+)/) ?? line.match(/^([\w-]+):\s*!?\[[^\]]*\]\(([^)]+)\)/);
    if (hit) {
      let link = hit[2].trim();
      try { link = decodeURI(link); } catch { /* keep raw */ }
      out.push({ id: hit[1], link });
    }
  }
  return out;
}

interface TextEl { type: string; id: string; text?: string; originalText?: string; isDeleted?: boolean }

/** Rewrite the drawing block (and the Text Elements index Obsidian uses) in place. */
export function serializeObsidian(
  original: string, sceneJson: string, compressed: boolean, elements: readonly unknown[], equations: Map<string, string> = new Map(),
  newLinks: Map<string, string> = new Map(),
): string {
  const payload = compressed
    ? (LZString.compressToBase64(sceneJson).match(/.{1,256}/g) ?? []).join("\n\n")
    : sceneJson;
  const lang = compressed ? "compressed-json" : "json";

  let text = original;
  if (DRAWING.test(text)) {
    text = text.replace(DRAWING, (_all, head: string) => `${head}${lang}\n${payload}\n\`\`\``);
  } else {
    text = `${text.trimEnd()}\n\n%%\n## Drawing\n\`\`\`${lang}\n${payload}\n\`\`\`\n%%\n`;
  }

  const textIndex = (elements as TextEl[])
    .filter((e) => e.type === "text" && !e.isDeleted)
    .map((e) => `${e.originalText ?? e.text ?? ""} ^${e.id}\n\n`)
    .join("");
  if (TEXT_SECTION.test(text)) text = text.replace(TEXT_SECTION, (_a, head: string) => head + textIndex);
  return writeEquations(text, equations, newLinks);
}
