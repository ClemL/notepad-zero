// Release builds are GUI-subsystem apps (no console window). The elevated env helper exits before any UI starts.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod state;

use state::AppState;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use tauri::{DragDropEvent, Emitter, Manager, WindowEvent};

/// Paths passed on the command line ("Open with", file associations, second instance), made absolute.
fn file_args(argv: &[String], cwd: &std::path::Path) -> Vec<PathBuf> {
    argv.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| {
            let p = PathBuf::from(a);
            if p.is_absolute() { p } else { cwd.join(p) }
        })
        .filter(|p| p.is_file())
        .collect()
}

fn main() {
    // Elevated helper mode (spec §4.6): apply Machine env changes and exit. No window, no webview.
    let args: Vec<String> = std::env::args().collect();
    if let Some(i) = args.iter().position(|a| a == "--elevated-env-apply") {
        let code = match args.get(i + 1) {
            Some(f) => scratchpad_native::env::run_elevated_helper(std::path::Path::new(f)),
            None => 2,
        };
        std::process::exit(code);
    }

    let cwd = std::env::current_dir().unwrap_or_default();
    let startup = file_args(&args, &cwd);

    tauri::Builder::default()
        // Must be the first plugin: a second launch forwards its files here and exits.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let files = file_args(&argv, std::path::Path::new(&cwd));
            let st = app.state::<AppState>();
            for f in &files {
                st.scope.allow_file(f);
            }
            let _ = app.emit("open-files", files.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>());
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let state = AppState::new(app.handle().clone())?;
            for f in &startup {
                state.scope.allow_file(f);
            }
            *state.startup_files.lock().unwrap() = startup.iter().map(|p| p.to_string_lossy().into_owned()).collect();
            app.manage(state);
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                let st = window.state::<AppState>();
                let files: Vec<String> = paths
                    .iter()
                    .filter(|p| p.is_file())
                    .map(|p| {
                        st.scope.allow_file(p);
                        p.to_string_lossy().into_owned()
                    })
                    .collect();
                if !files.is_empty() {
                    let _ = window.emit("open-files", files);
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                // Give the UI a chance to write the session (unsaved buffers) before the window goes away.
                let st = window.state::<AppState>();
                if !st.closing.swap(true, Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                    let app = window.app_handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(5));
                        app.exit(0); // the UI did not answer; close anyway (the periodic snapshot is at most N s old)
                    });
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::startup_files,
            commands::app_exit,
            commands::fs_read,
            commands::fs_read_from,
            commands::fs_write,
            commands::fs_stat,
            commands::fs_open_dialog,
            commands::fs_save_dialog,
            commands::fs_pick_folder,
            commands::fs_list_dir,
            commands::fs_child,
            commands::fs_watch,
            commands::fs_unwatch,
            commands::resolve_resource,
            commands::search_run,
            commands::search_cancel,
            commands::replace_preview,
            commands::replace_apply,
            commands::run_start,
            commands::run_kill,
            commands::run_has_motw,
            commands::env_list,
            commands::env_apply,
            commands::env_backups,
            commands::env_restore,
            commands::env_expand,
            commands::env_paths_exist,
            commands::session_load,
            commands::session_save,
            commands::store_load,
            commands::store_save,
            commands::sidecar_request,
            commands::ps_request,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Scratchpad");
}
