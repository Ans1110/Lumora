import { useStore } from "../store";

export interface Choice { id: string; label: string; kind?: "primary" | "danger" }
export interface ConfirmReq { title: string; message: string; choices: Choice[]; resolve: (id: string) => void }

/** In-app modal; resolves with the chosen id ("cancel" on Esc / backdrop). */
export function askChoice(title: string, message: string, choices: Choice[]): Promise<string> {
  return new Promise((resolve) => useStore.getState().set({ confirm: { title, message, choices, resolve } }));
}

export const confirmDanger = async (title: string, message: string, label: string) =>
  (await askChoice(title, message, [{ id: "cancel", label: "Cancel" }, { id: "ok", label, kind: "danger" }])) === "ok";
