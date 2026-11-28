mod commands;
mod parser;
mod sandbox;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::scan_compilers,
            commands::detect_compilers,
            commands::execute_build_command,
            sandbox::execute_build,
            sandbox::is_mock_mode_enabled,
            parser::parse_compile_commands,
            parser::default_compile_commands_path,
            commands::write_text_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}