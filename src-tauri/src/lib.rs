mod error;
mod fs;
mod git;
mod pdf;
mod watcher;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// Set once the frontend has confirmed quitting (no unsaved work, or the user chose).
static ALLOW_EXIT: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    ALLOW_EXIT.store(true, Ordering::SeqCst);
    app.exit(0);
}
use tauri::{Emitter, Manager};

/// Files handed to us by Finder ("Open With") before the webview was ready.
#[derive(Default)]
struct PendingOpen(Mutex<Vec<String>>);

#[tauri::command]
fn take_pending_opens(state: tauri::State<'_, PendingOpen>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

#[tauri::command]
fn startup_args() -> Vec<String> {
    std::env::args().skip(1).filter(|a| !a.starts_with('-')).collect()
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(watcher::WatchState::default())
        .manage(PendingOpen::default())
        .invoke_handler(tauri::generate_handler![
            take_pending_opens,
            quit_app,
            startup_args,
            fs::list_dir,
            fs::list_files,
            fs::read_text,
            fs::read_bytes,
            fs::write_text,
            fs::create_file,
            fs::create_dir,
            fs::rename_path,
            fs::copy_path,
            fs::trash_path,
            fs::reveal_in_finder,
            fs::open_external,
            fs::path_exists,
            fs::path_kind,
            fs::open_in_browser,
            fs::write_bytes,
            pdf::jpeg_to_pdf,
            git::git_info,
            git::git_file_history,
            git::git_file_at,
            git::git_file_before,
            git::git_status,
            pdf::pdf_delete_pages,
            pdf::pdf_extract_pages,
            pdf::pdf_rotate_pages,
            pdf::pdf_page_count,
            pdf::pdf_merge,
            watcher::watch_dir,
            watcher::unwatch,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Lumora");

    app.run(|handle, event| {
        // ⌘Q / last window closing: let the frontend check for unsaved work first
        if let tauri::RunEvent::ExitRequested { api, .. } = &event {
            if !ALLOW_EXIT.load(Ordering::SeqCst) {
                api.prevent_exit();
                let _ = handle.emit("quit-requested", ());
            }
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = event {
            let files: Vec<String> = urls
                .into_iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            handle.state::<PendingOpen>().0.lock().unwrap().extend(files.iter().cloned());
            let _ = handle.emit("open-files", files);
        }
    });
}
