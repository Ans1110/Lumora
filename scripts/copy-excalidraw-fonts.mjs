// Excalidraw loads its fonts from EXCALIDRAW_ASSET_PATH at runtime. Ship them locally so the
// app works offline and never hits a CDN.
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
const dst = join(root, "public/fonts");
if (!existsSync(src)) {
  console.warn("excalidraw fonts not found, skipping");
  process.exit(0);
}
if (!existsSync(dst)) {
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, { recursive: true });
  console.log("copied excalidraw fonts -> public/fonts");
}
