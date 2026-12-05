/**
 * Open spreadsheets stay in memory while their tab is open (switching tabs must not lose
 * unsaved edits). The formula engine is destroyed only when the tab closes.
 */
export interface SheetEntry {
  X: unknown; hf: { destroy(): void }; wb: unknown;
  sheets: unknown[]; si: number; dirty: boolean;
}
export const sheetEntries = new Map<string, SheetEntry>();

let saver: ((path: string) => Promise<void>) | null = null;
export const registerSheetSaver = (f: (path: string) => Promise<void>) => { saver = f; };
export const saveSheet = (path: string) => (saver ? saver(path) : Promise.resolve());

export function dropSheet(path: string) {
  sheetEntries.get(path)?.hf.destroy();
  sheetEntries.delete(path);
}
