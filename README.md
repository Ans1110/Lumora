# Lumora

A light, fast macOS workspace for **Markdown, spreadsheets, PDF, HTML and Excalidraw**, with git history built in.
Built with Tauri 2 (Rust) + React + TypeScript. The bundle is about 23 MB.

![Lumora demo: Markdown live preview, spreadsheet sort and filter, PDF, Excalidraw and git history](docs/lumora-demo.gif)

## Download

**[⬇ Download Lumora for macOS (Apple Silicon)](https://github.com/Ans1110/Lumora/releases/latest/download/Lumora_0.1.1_aarch64.dmg)** · [All releases](https://github.com/Ans1110/Lumora/releases)

1. Open the `.dmg` and drag **Lumora** into **Applications**.
2. Lumora isn't notarized by Apple yet, so allow it once:
   ```bash
   xattr -dr com.apple.quarantine /Applications/Lumora.app
   ```
   Or right-click **Lumora** → **Open** → **Open**.

Requires an Apple Silicon Mac (M1 or later) and macOS 11 or later.

## Build from source

```bash
bun install            # also copies Excalidraw fonts into public/fonts (offline)
bun run app:dev        # development
bun run app:build      # release .app + .dmg in src-tauri/target/release/bundle
bun run app:install    # build + install to /Applications/Lumora.app
bun run app:defaults   # make Lumora the default app for XLSX / CSV / PDF
```

The Rust toolchain is pinned in `rust-toolchain.toml` (rustup installs it automatically).

## Features

| Area | What you get |
|---|---|
| **Markdown** | Obsidian-style **Live** preview (syntax hides off the cursor line; tables, images, checkboxes and code blocks render), **Source**, **Read**. Autosave, ⌘-click links |
| **Spreadsheets** | `.xlsx .xlsm .xls .ods .csv`: virtualised grid with about 400 Excel functions (HyperFormula). Sort A→Z / Z→A, AutoFilter (conditions, search, value checklist), auto-fit columns, text overflow, undo/redo, copy/paste with Excel |
| **PDF** | pdf.js viewer with selectable text. Rotate, delete and extract pages, merge PDFs (lopdf, in Rust) |
| **HTML** | Sandboxed rendered preview (relative assets work), source editing, open in your default browser |
| **Excalidraw** | `.excalidraw` and Obsidian `.excalidraw.md` files. LaTeX formulas (MathJax), PNG / SVG / PDF export, drop images from Finder, offline fonts |
| **Git** | Per-file history, diffs (in commit / vs current), restore a version, M/A/D status in the tree |
| **Workspace** | Lazy virtualised file tree, live fs watcher, quick open, open files or folders, drag and drop onto the window |
| **Look** | Moonlight palette over native macOS vibrancy (adjustable opacity), VS Code-style caret (expand / smooth / phase / blink / solid + smooth caret) |

### Shortcuts

All shortcuts can be changed under **Settings (⌘,)**.

| Keys | Action |
|---|---|
| ⌘O / ⌘⇧O | Open file / folder |
| ⌘P | Quick open |
| ⌘N | New note |
| ⌘E | Markdown: Live → Source → Read |
| ⌘+ / ⌘− / ⌘0 / pinch | Zoom (Markdown, spreadsheets, PDF) |
| ⌘⇧L | Spreadsheet filter |
| ⌘⇧H | Git history |
| ⌘\ | Toggle sidebar |
| ⌘W / ⌘1–9 | Close / switch tab |

## Performance and safety notes

- **Startup:** the first chunk is only the shell (about 270 KB). The editor, pdf.js, Excalidraw, MathJax, SheetJS and HyperFormula load the first time you use them.
- **Memory:**
  - Only the active tab is mounted. Editor states and spreadsheet engines are kept per tab and freed when the tab closes.
  - PDF pages keep a canvas only while they are near the viewport.
  - Every listener, observer and timer is cleaned up on unmount.
- **IPC:** binary files cross IPC as raw bytes. File, git and PDF work runs on Rust blocking threads.
- **Saving:**
  - Saves are atomic (temp file + rename). Deletes go to the Trash.
  - You are asked before unsaved spreadsheet edits are lost, and before quitting.
  - PDF rotate and delete operations ask for confirmation first.
- **Release profile:** fat LTO, `opt-level = "s"`, stripped. `panic = "unwind"`, so a failing background task can't take the app down.

## Notes

- **Spreadsheet saving** keeps values, formulas, number formats and column widths. Cell styling (fonts, fills) is not written back, so saving is manual (⌘S).
- **HTML as default app:** macOS only lets you make Lumora the default for `.html` yourself, in Finder (Get Info → Open with → Change All).

## License

Copyright (c) 2026 Ans1110

Lumora is free software, licensed under the **GNU General Public License v3.0**. See [LICENSE](LICENSE).
It bundles HyperFormula 3.x (GPL-3.0) and other open-source libraries under their own compatible licences.
