use crate::error::Result;
use notify_debouncer_mini::{new_debouncer, DebouncedEventBatch, notify::RecursiveMode, DebounceEventResult, Debouncer};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

/// Only one folder is watched at a time; replacing the debouncer drops (and stops) the old watcher.
#[derive(Default)]
pub struct WatchState(Mutex<Option<Debouncer<notify_debouncer_mini::notify::RecommendedWatcher>>>);

#[derive(Serialize, Clone)]
struct FsChanged {
    paths: Vec<String>,
    git: bool,
}

#[tauri::command]
pub fn watch_dir(app: AppHandle, state: State<'_, WatchState>, path: String) -> Result<()> {
    let mut guard = state.0.lock().unwrap();
    *guard = None; // stop previous watcher first

    let mut debouncer = new_debouncer(Duration::from_millis(250), move |res: DebounceEventResult| {
        let events = match res {
            Ok(DebouncedEventBatch::Events(ev)) => ev,
            // events were dropped: tell the UI to do a full refresh
            Ok(_) => {
                let _ = app.emit("fs-changed", FsChanged { paths: vec![], git: true });
                return;
            }
            Err(_) => return,
        };
        let mut git = false;
        let mut paths = BTreeSet::new();
        for e in events {
            let s = e.path.to_string_lossy();
            if s.contains("/.git/") {
                git = true;
            } else if !s.contains("/node_modules/") && !s.ends_with(".lumora-tmp") {
                paths.insert(s.into_owned());
            }
        }
        if paths.is_empty() && !git {
            return;
        }
        // cap payload: a mass change (git checkout) just triggers a full refresh
        let paths: Vec<String> = paths.into_iter().take(500).collect();
        let _ = app.emit("fs-changed", FsChanged { paths, git });
    })
    .map_err(|e| e.to_string())?;
    debouncer
        .watcher()
        .watch(Path::new(&path), RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    *guard = Some(debouncer);
    Ok(())
}

#[tauri::command]
pub fn unwatch(state: State<'_, WatchState>) {
    *state.0.lock().unwrap() = None;
}
