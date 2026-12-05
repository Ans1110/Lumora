import type { EditorState } from "@codemirror/state";

/** Editor states survive tab switches (keeps undo history + scroll); freed when the tab closes. */
export const editorStates = new Map<string, { state: EditorState; scroll: number }>();
export const dropEditorState = (p: string) => editorStates.delete(p);
