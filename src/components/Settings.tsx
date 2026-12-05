import { useEffect, useState } from "react";
import { useStore } from "../store";
import { COMMANDS, comboFromEvent, prettyCombo } from "../lib/shortcuts";
import { I } from "./icons";

export default function Settings() {
  const keys = useStore((s) => s.keys);
  const glass = useStore((s) => s.glass);
  const caretBlink = useStore((s) => s.caretBlink);
  const smoothCaret = useStore((s) => s.smoothCaret);
  const setCaret = useStore((s) => s.setCaret);
  const { setKeys, setGlass, set } = useStore.getState();
  const [rec, setRec] = useState<string | null>(null);
  const close = () => set({ settings: false });

  // record the next key combo for the selected command
  useEffect(() => {
    if (!rec) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") { setRec(null); return; }
      if (["Meta", "Control", "Alt", "Shift"].includes(e.key)) return; // wait for the real key
      const combo = comboFromEvent(e);
      if (!combo) return;
      const next = { ...keys, [rec]: combo };
      // one combo -> one command: unbind whoever had it
      for (const c of COMMANDS) if (c.id !== rec && next[c.id] === combo) next[c.id] = "";
      setKeys(next);
      setRec(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [rec, keys, setKeys]);

  useEffect(() => {
    if (rec) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette settings">
        <div className="modal-head">
          <span className="t"><b>Settings</b></span>
          <button className="icon-btn" onClick={close}><I.x /></button>
        </div>
        <div className="body">
          <h3>Appearance</h3>
          <div className="set-row">
            <span className="l">Background opacity</span>
            <input type="range" min={0.1} max={0.95} step={0.01} value={glass} onChange={(e) => setGlass(+e.target.value)} />
            <span className="lbl" style={{ width: 36, textAlign: "right" }}>{Math.round(glass * 100)}%</span>
          </div>

          <h3>Editor</h3>
          <div className="set-row">
            <span className="l">Cursor blinking<br /><small className="set-desc">Control the cursor animation style.</small></span>
            <select className="set-select" value={caretBlink} onChange={(e) => setCaret({ caretBlink: e.target.value as typeof caretBlink })}>
              <option value="blink">blink</option>
              <option value="smooth">smooth</option>
              <option value="phase">phase</option>
              <option value="expand">expand</option>
              <option value="solid">solid</option>
            </select>
          </div>
          <div className="set-row">
            <span className="l">Smooth caret animation<br /><small className="set-desc">The cursor glides to its new position instead of jumping.</small></span>
            <select className="set-select" value={smoothCaret ? "on" : "off"} onChange={(e) => setCaret({ smoothCaret: e.target.value === "on" })}>
              <option value="on">on</option>
              <option value="off">off</option>
            </select>
          </div>

          <h3>Keyboard shortcuts</h3>
          {COMMANDS.map((c) => {
            const combo = keys[c.id];
            return (
              <div className="set-row" key={c.id}>
                <span className="l">{c.label}</span>
                <button className={"keycap" + (rec === c.id ? " rec" : "")} onClick={() => setRec(rec === c.id ? null : c.id)}
                  title="Click, then press the new shortcut (Esc to cancel)">
                  {rec === c.id ? "press keys…" : prettyCombo(combo)}
                </button>
                <button className="link-btn" title="Unbind" onClick={() => setKeys({ ...keys, [c.id]: "" })}>clear</button>
                <button className="link-btn" title={`Default: ${prettyCombo(c.def)}`} disabled={combo === c.def}
                  onClick={() => {
                    const next = { ...keys, [c.id]: c.def };
                    for (const o of COMMANDS) if (o.id !== c.id && next[o.id] === c.def) next[o.id] = "";
                    setKeys(next);
                  }}>reset</button>
              </div>
            );
          })}
          <div className="set-row" style={{ color: "var(--muted)", fontSize: 12 }}>
            <span className="l">Fixed: ⌘S save · ⌘1–9 switch tab · ⌘F find in editor · ⌘Z / ⌘⇧Z undo / redo</span>
          </div>
        </div>
      </div>
    </div>
  );
}
