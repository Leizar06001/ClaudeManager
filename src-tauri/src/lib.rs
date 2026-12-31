mod claude_web;
mod commands;
mod discover;
mod claude_config;
mod error;
mod files;
#[cfg(target_os = "macos")]
mod keychain;
mod notes;
mod page_scripts;
mod paths;
mod port_forward;
mod remote;
mod settings;
mod ssh;
mod ssh_agent;
mod tunnel;
mod tailscale;
mod terminal;
mod usage;
mod local;
mod wsl;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before any thread: what the app runs here finds tmux (macOS).
    local::complete_path();
    // Before any page or request: what the last version kept in the keychain.
    #[cfg(target_os = "macos")]
    keychain::take_over();
    tauri::Builder::default()
        // No script of theirs in the pages: claude.ai's tabs keep their
        // browser's own functions (see `page_scripts`).
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(page_scripts::without_page_script(tauri_plugin_notification::init()))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(page_scripts::without_page_script(tauri_plugin_dialog::init()))
        .setup(|app| {
            ssh::events::set_app(app.handle().clone());
            // Keys unlocked for a while are locked again when their time is
            // up, also when nothing uses SSH meanwhile.
            std::thread::spawn(|| loop {
                ssh_agent::lock_expired();
                std::thread::sleep(std::time::Duration::from_secs(60));
            });
            // The port forwards ticked "au démarrage".
            commands::port_forwards_at_launch();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::hosts_list,
            commands::pairing_preview,
            commands::host_pair,
            commands::host_rename,
            commands::host_set_icon,
            commands::host_remove,
            commands::host_set_ssh_user,
            commands::host_info,
            commands::host_set_settings,
            commands::dirs_list,
            commands::accounts_list,
            commands::account_create,
            commands::account_delete,
            commands::account_rename,
            commands::account_set_color,
            commands::account_logout,
            commands::login_start,
            commands::login_submit,
            commands::login_cancel,
            commands::sessions_list,
            commands::session_new,
            commands::session_resume,
            commands::session_restart,
            commands::session_stop,
            commands::session_rename,
            commands::before_update,
            commands::update_failed,
            commands::note_read,
            commands::note_write,
            commands::note_delete,
            commands::note_export,
            commands::session_transfer_plan,
            commands::session_transfer,
            commands::session_archive,
            commands::archived_list,
            commands::archive_restore,
            commands::archive_delete,
            commands::rc_servers_list,
            commands::rc_server_start,
            commands::rc_server_stop,
            commands::window_screen,
            commands::window_screen_colored,
            commands::window_keys,
            commands::open_terminal,
            commands::ssh_keys_list,
            commands::ssh_key_generate,
            commands::host_set_ssh_key,
            commands::ssh_probe,
            commands::ssh_install_key,
            commands::ssh_key_state,
            commands::ssh_key_unlock,
            commands::ssh_key_lock,
            commands::ssh_key_set_passphrase,
            commands::tailscale_ssh_enable,
            commands::tailscale_ssh_disable,
            commands::open_tailscale_check,
            commands::host_security,
            commands::host_clients,
            commands::host_client_revoke,
            commands::host_pairing_code,
            commands::host_set_ssh_host,
            commands::host_set_tunnel,
            commands::host_tunnel_port,
            commands::tailnet_peers,
            commands::pairing_code_over_ssh,
            commands::server_update,
            commands::open_shell,
            commands::server_uninstall,
            commands::host_activity,
            commands::terminal_open,
            commands::terminal_input,
            commands::terminal_resize,
            commands::terminal_scroll,
            commands::terminal_redraw,
            commands::terminal_close,
            commands::wsl_distros,
            commands::wsl_install,
            commands::wsl_create,
            commands::wsl_start,
            commands::wsl_default_folder,
            commands::wsl_pair,
            commands::local_machine,
            commands::local_install,
            commands::local_pair,
            commands::settings_get,
            commands::settings_set,
            commands::open_data_folder,
            commands::open_project_page,
            commands::host_usage,
            commands::host_limits,
            commands::host_health,
            commands::claude_settings_get,
            commands::claude_settings_set,
            commands::tailscale_tailnet,
            commands::tailscale_validate,
            commands::tailscale_apply,
            commands::open_tailscale_keys,
            commands::open_in_claude,
            commands::open_claude_url,
            commands::claude_web_place,
            commands::claude_web_hide,
            commands::claude_web_close,
            commands::claude_web_go,
            commands::claude_web_in_browser,
            commands::claude_web_sign_in,
            commands::claude_web_set_color,
            commands::claude_web_add,
            commands::claude_web_rename,
            commands::claude_web_remove,
            commands::port_forwards_list,
            commands::port_forward_add,
            commands::port_forward_remove,
            commands::port_forward_set_auto_start,
            commands::port_forward_start,
            commands::port_forward_stop,
            commands::open_local_port,
            files::files_list,
            files::files_mkdir,
            files::files_rename,
            files::files_delete,
            files::files_download,
            files::files_upload,
            files::files_cancel,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Claude Manager")
        .run(|_, event| {
            // The SSH tunnels and the app's terminals close with it.
            if let tauri::RunEvent::Exit = event {
                tunnel::close_all();
                port_forward::stop_all();
                terminal::close_all();
            }
        });
}
