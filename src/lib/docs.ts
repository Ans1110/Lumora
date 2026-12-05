import { ipc } from "./ipc";
import { useStore } from "../store";

/**
 * Text buffers for open text-like tabs, kept outside React so typing never re-renders the tree.
 * Entries are removed when a tab closes (see App) -> no unbounded growth.
 */
interface Doc { text: string; saved: string; lastWrite: number }
const docs = new Map<string, Doc>();

export async function loadDoc(path: string): Promise<string> {
  const d = docs.get(path);
  if (d) return d.text;
  const text = await ipc.readText(path);
  docs.set(path, { text, saved: text, lastWrite: 0 });
  return text;
}

export function updateDoc(path: string, text: string) {
  const d = docs.get(path);
  if (!d) return;
  d.text = text;
  useStore.getState().setDirty(path, text !== d.saved);
}

export async function saveDoc(path: string) {
  const d = docs.get(path);
  if (!d || d.text === d.saved) return;
  const text = d.text;
  d.lastWrite = Date.now();
  await ipc.writeText(path, text);
  d.saved = text;
  useStore.getState().setDirty(path, d.text !== d.saved);
}

/** Called by the fs watcher. Returns new text if the buffer should be replaced. */
export async function diskChanged(path: string): Promise<string | null> {
  const d = docs.get(path);
  if (!d) return null;
  if (Date.now() - d.lastWrite < 1500) return null; // our own write echoing back
  if (d.text !== d.saved) return null; // user has unsaved edits – never clobber them
  try {
    const text = await ipc.readText(path);
    if (text === d.saved) return null;
    d.text = d.saved = text;
    return text;
  } catch {
    return null;
  }
}

export const dropDoc = (path: string) => docs.delete(path);
export const renameDoc = (from: string, to: string) => {
  const d = docs.get(from);
  if (d) {
    docs.delete(from);
    docs.set(to, d);
  }
};
export const peekDoc = (path: string) => docs.get(path)?.text;
export const markSaved = (path: string, text: string) => {
  const d = docs.get(path);
  if (d) { d.text = d.saved = text; d.lastWrite = Date.now(); }
  useStore.getState().setDirty(path, false);
};
