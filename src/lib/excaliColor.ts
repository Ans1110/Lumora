/**
 * Excalidraw's dark theme draws the whole canvas through `invert(93%) hue-rotate(180deg)`
 * (SVG images included). Colours stored in the scene are therefore "light-mode" colours;
 * these helpers convert between what is stored and what you actually see.
 */
const P = 0.93;
// CSS hue-rotate(180deg) matrix
const H = [
  [-0.574, 1.43, 0.144],
  [0.426, 0.43, 0.144],
  [0.426, 1.43, -0.856],
];
const det3 = (m: number[][]) =>
  m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
  m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
  m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
const HI = (() => {
  const d = det3(H);
  const c = (r: number, k: number) => {
    const rows = [0, 1, 2].filter((i) => i !== r), cols = [0, 1, 2].filter((j) => j !== k);
    const minor = H[rows[0]][cols[0]] * H[rows[1]][cols[1]] - H[rows[0]][cols[1]] * H[rows[1]][cols[0]];
    return ((r + k) % 2 ? -minor : minor) / d;
  };
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => c(j, i)));
})();

const parse = (hex: string): number[] | null => {
  let h = hex.trim().replace(/^#/, "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}/i.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
};
const hex = (v: number[]) =>
  "#" + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, "0")).join("");
const mul = (m: number[][], v: number[]) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);

/** stored scene colour -> colour on screen */
export function toDisplay(stored: string): string {
  const v = parse(stored);
  if (!v) return stored;
  const h = stored.trim().replace(/^#/, "");
  const alpha = h.length === 8 ? h.slice(6) : "";
  return hex(mul(H, v.map((x) => x * (1 - P) + (1 - x) * P))) + alpha;
}

/** colour you want to see -> colour to store (clamped to the reachable range) */
export function toStored(display: string): string {
  const v = parse(display);
  if (!v) return display;
  const inv = mul(HI, v).map((x) => Math.min(1, Math.max(0, x)));
  return hex(inv.map((y) => (y - P) / (1 - 2 * P)));
}

/** Excalidraw's own stroke palette (stored values): "#000000" shows as near-white (#ededed). */
export const LATEX_COLORS = ["#000000", "#e03131", "#2f9e44", "#1971c2", "#f08c00", "#9c36b5", "#0c8599", "#846358"];
export const DEFAULT_LATEX_COLOR = "#000000";

/** Canvas backgrounds as they look on screen -> stored values; "transparent" shows Lumora's own background. */
export const BG_COLORS = ["transparent", ...[
  "#121212", // Excalidraw dark
  "#222436", // moonlight
  "#1b2338", // navy
  "#16261f", // forest
  "#2a1e30", // plum
  "#2b2622", // warm grey
  "#3a3a3a", // slate
  "#e6e6e6", // paper (light)
].map(toStored)];
