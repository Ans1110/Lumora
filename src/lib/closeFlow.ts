/** Guards around closing tabs / quitting so unsaved work is never silently lost. */
import { useStore } from "../store";
import { askChoice } from "./confirm";
import { saveSheet } from "./sheetCache";
import { basename } from "./ipc";

/** Ask every mounted autosaving view (editor, drawing) to write its pending changes now. */
export async function flushAll() {
  const pending: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent("lumora:flush", { detail: pending }));
  await Promise.allSettled(pending);
}

/** Only manual-save views (spreadsheets) can hold unsaved work beyond a flush. */
const needsSave = (path: string) => {
  const st = useStore.getState();
  const tab = st.tabs.find((t) => t.path === path);
  return !!tab && tab.kind === "sheet" && !!st.dirty[path];
};

export async function requestCloseTab(path: string): Promise<boolean> {
  if (needsSave(path)) {
    const r = await askChoice(
      `Save changes to “${basename(path)}”?`,
      "Your changes will be lost if you don't save them.",
      [{ id: "cancel", label: "Cancel" }, { id: "discard", label: "Don't Save", kind: "danger" }, { id: "save", label: "Save", kind: "primary" }],
    );
    if (r === "cancel") return false;
    if (r === "save") {
      try { await saveSheet(path); } catch (e) { useStore.getState().notify(`Save failed: ${e}`); return false; }
    }
  } else {
    await flushAll();
  }
  useStore.getState().closeTab(path);
  return true;
}

/** Returns true when it is OK to quit. */
export async function requestQuit(): Promise<boolean> {
  await flushAll();
  const st = useStore.getState();
  const unsaved = st.tabs.filter((t) => needsSave(t.path));
  if (!unsaved.length) return true;
  const names = unsaved.map((t) => "• " + basename(t.path)).join("\n");
  const r = await askChoice(
    unsaved.length === 1 ? "You have an unsaved spreadsheet" : `You have ${unsaved.length} unsaved spreadsheets`,
    `${names}\n\nSave before quitting?`,
    [{ id: "cancel", label: "Cancel" }, { id: "discard", label: "Quit Without Saving", kind: "danger" }, { id: "save", label: "Save All & Quit", kind: "primary" }],
  );
  if (r === "cancel") return false;
  if (r === "save") {
    for (const t of unsaved) {
      try { await saveSheet(t.path); } catch (e) { st.notify(`Save failed: ${e}`); return false; }
    }
  }
  return true;
}
