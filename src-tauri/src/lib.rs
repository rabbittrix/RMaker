mod commands;
mod parser;
mod release;
mod sandbox;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(release::PipelineState::default())
        .invoke_handler(tauri::generate_handler![
            release::default_pipeline_project,
            release::load_pipeline_plan,
            release::run_release_pipeline,
            release::cancel_release_pipeline,
            release::create_release_bundle,
            release::triage_log,
            release::run_cmake_command,
            release::read_text_file,
            release::scan_toolchains,
            release::probe_toolchain,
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