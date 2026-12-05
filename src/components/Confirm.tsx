import { useEffect, useRef } from "react";
import { useStore } from "../store";

export default function Confirm() {
  const req = useStore((s) => s.confirm);
  const primary = useRef<HTMLButtonElement>(null);
  const done = (id: string) => {
    useStore.getState().set({ confirm: null });
    req?.resolve(id);
  };
  useEffect(() => {
    if (!req) return;
    primary.current?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done("cancel"); }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req]);
  if (!req) return null;
  const last = req.choices[req.choices.length - 1];
  return (
    <div className="overlay confirm-overlay" onMouseDown={(e) => e.target === e.currentTarget && done("cancel")}>
      <div className="palette confirm" role="alertdialog" aria-label={req.title}>
        <div className="c-title">{req.title}</div>
        <div className="c-msg">{req.message}</div>
        <div className="c-foot">
          {req.choices.map((c) => (
            <button key={c.id} ref={c === last ? primary : undefined}
              className={"btn" + (c.kind === "primary" ? " primary" : c.kind === "danger" ? " danger-fill" : "")}
              onClick={() => done(c.id)}>{c.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}
