import { createRoot } from "react-dom/client";
import App from "./App";
import { restoreSession } from "./store";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<App />);
// restore after first paint so the window appears immediately
requestAnimationFrame(() => restoreSession());
