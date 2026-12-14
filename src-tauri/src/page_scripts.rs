//! Plugins without the scripts they put in every page.
//!
//! Tauri adds a plugin's script to every webview, the claude.ai tabs
//! included (Tauri's webviews on Windows and macOS). The notification
//! plugin's replaces the browser's `Notification`, the dialog plugin's
//! `alert` and `confirm`: claude.ai would get the app's in place of its
//! browser's. The app's own page doesn't need them: it calls the plugins'
//! commands.

use serde_json::Value as JsonValue;
use tauri::ipc::Invoke;
use tauri::plugin::Plugin;
use tauri::webview::PageLoadPayload;
use tauri::{AppHandle, RunEvent, Runtime, Url, Webview, Window};

/// `plugin`, all but its page script.
pub fn without_page_script<R: Runtime, P: Plugin<R>>(plugin: P) -> WithoutPageScript<P> {
    WithoutPageScript(plugin)
}

pub struct WithoutPageScript<P>(P);

impl<R: Runtime, P: Plugin<R>> Plugin<R> for WithoutPageScript<P> {
    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn initialize(&mut self, app: &AppHandle<R>, config: JsonValue) -> Result<(), Box<dyn std::error::Error>> {
        self.0.initialize(app, config)
    }

    // `initialization_script_2` comes from this one: none either.
    fn initialization_script(&self) -> Option<String> {
        None
    }

    fn window_created(&mut self, window: Window<R>) {
        self.0.window_created(window)
    }

    fn webview_created(&mut self, webview: Webview<R>) {
        self.0.webview_created(webview)
    }

    fn on_navigation(&mut self, webview: &Webview<R>, url: &Url) -> bool {
        self.0.on_navigation(webview, url)
    }

    fn on_page_load(&mut self, webview: &Webview<R>, payload: &PageLoadPayload<'_>) {
        self.0.on_page_load(webview, payload)
    }

    fn on_event(&mut self, app: &AppHandle<R>, event: &RunEvent) {
        self.0.on_event(app, event)
    }

    fn extend_api(&mut self, invoke: Invoke<R>) -> bool {
        self.0.extend_api(invoke)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::plugin::Builder;
    use tauri::Wry as MockRuntime;

    #[test]
    fn keeps_the_plugin_but_not_its_script() {
        let plugin = Builder::<MockRuntime>::new("probe").js_init_script(String::from("window.alert = () => {}")).build();
        assert!(Plugin::<MockRuntime>::initialization_script_2(&plugin).is_some());
        let quiet = without_page_script(plugin);
        assert_eq!(Plugin::<MockRuntime>::name(&quiet), "probe");
        assert!(Plugin::<MockRuntime>::initialization_script(&quiet).is_none());
        assert!(Plugin::<MockRuntime>::initialization_script_2(&quiet).is_none());
    }
}
