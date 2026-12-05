/** Tiny check kept apart from the parser so lz-string isn't in the startup bundle. */
export function isObsidianExcalidraw(text: string): boolean {
  const fm = text.slice(0, 4000).match(/^---\s*\n([\s\S]*?)\n---/);
  return !!fm && /excalidraw-plugin\s*:/.test(fm[1]);
}
