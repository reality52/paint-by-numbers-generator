// Tauri commands can be added here if needed in the future.
// For now the app is fully frontend — no Rust backend logic required.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
