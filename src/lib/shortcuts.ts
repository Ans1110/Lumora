/**
 * User-configurable global shortcuts. Combos are stored as "Mod+Shift+H" strings
 * (Mod = ⌘). Overrides live in localStorage; "" means the command is unbound.
 */
export interface Command { id: string; label: string; def: string }

export const COMMANDS: Command[] = [
  { id: "openFile", label: "Open file…", def: "Mod+O" },
  { id: "openFolder", label: "Open folder…", def: "Mod+Shift+O" },
  { id: "quickOpen", label: "Quick open", def: "Mod+P" },
  { id: "newNote", label: "New note", def: "Mod+N" },
  { id: "closeTab", label: "Close tab", def: "Mod+W" },
  { id: "nextTab", label: "Next tab", def: "Ctrl+Tab" },
  { id: "prevTab", label: "Previous tab", def: "Ctrl+Shift+Tab" },
  { id: "toggleSidebar", label: "Toggle sidebar", def: "Mod+\\" },
  { id: "locateFile", label: "Select opened file in tree", def: "Alt+F1" },
  { id: "toggleGit", label: "Toggle git history", def: "Mod+Shift+H" },
  { id: "cycleMode", label: "Markdown: Live → Source → Read", def: "Mod+E" },
  { id: "settings", label: "Settings", def: "Mod+," },
];

const LS = "lumora:keys";

export function loadKeys(): Record<string, string> {
  let over: Record<string, string> = {};
  try { over = JSON.parse(localStorage.getItem(LS) || "{}"); } catch { /* defaults */ }
  return Object.fromEntries(COMMANDS.map((c) => [c.id, over[c.id] ?? c.def]));
}

export function saveKeys(keys: Record<string, string>) {
  const over: Record<string, string> = {};
  for (const c of COMMANDS) if (keys[c.id] !== c.def) over[c.id] = keys[c.id];
  try { localStorage.setItem(LS, JSON.stringify(over)); } catch { /* ignore */ }
}

const CODE_KEYS: Record<string, string> = {
  Backslash: "\\", Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'",
  BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=", Backquote: "`",
  Tab: "Tab", Enter: "Enter", Space: "Space", Backspace: "Backspace", Escape: "Escape",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
};

/** Layout-independent combo from a key event (uses e.code so Shift doesn't change the key). */
export function comboFromEvent(e: KeyboardEvent): string | null {
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
  else key = CODE_KEYS[e.code];
  if (!key) return null;
  const parts = [];
  if (e.metaKey) parts.push("Mod");
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

const SYM: Record<string, string> = { Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Up: "↑", Down: "↓", Left: "←", Right: "→", Enter: "↵", Backspace: "⌫", Escape: "⎋", Tab: "⇥" };
export const prettyCombo = (c: string) => (c ? c.split("+").map((p) => SYM[p] ?? p).join("") : "—");
