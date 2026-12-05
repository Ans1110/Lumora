/** Cached flat file list for quick-open; invalidated by the fs watcher. */
export let fileIndex: { root: string; files: string[] } | null = null;
export const setFileIndex = (v: typeof fileIndex) => { fileIndex = v; };
export const invalidateQuickOpen = () => { fileIndex = null; };
