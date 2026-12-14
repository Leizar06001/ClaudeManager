//! claude.ai/code in a tab of the app, one per Claude account: each keeps its
//! own sign-in (its own browser data), so the Remote Control sessions of every
//! account are a click away, also on machines without the server.
//!
//! claude.ai refuses to show in a frame: the page is a web view of its own,
//! laid by the app over the tab's place in the main window (and hidden when
//! the tab is). It gets none of the app's commands.
//!
//! Signing in happens in a window of its own, on the same browser data:
//! claude.ai's sign-in check (hCaptcha) refuses a page smaller than its
//! window ("Impossible de vérifier votre navigateur"), which is what a tab
//! is. Right after a sign-in, claude.ai also saves this browser's device key
//! (Trusted devices: the messages of Remote Control sessions load only on a
//! verified device), so the window stays until it has, or a few seconds when
//! claude.ai asks for none. Then the tab goes where the window got to.
//!
//! On Linux the view is a plain WebKitGTK one, not Tauri's: Tauri and wry put
//! their scripts in every page they show (`window.ipc`, its message handler,
//! their internals). Elsewhere, Tauri's child webview.

use std::path::PathBuf;

use tauri::AppHandle;

use crate::error::{AppError, AppResult};
use crate::settings::{self, ClaudeWeb, Settings};

const HOME: &str = "https://claude.ai/code";
/// A full sign-in, even when signed in: verifying the device needs one.
const SIGN_IN: &str = "https://claude.ai/login?reauth=1&returnTo=%2Fcode";
/// Seconds signed in, claude.ai asking for no device verification, before
/// the sign-in window closes.
const SETTLE_SECS: u64 = 8;

/// Where the sign-in window starts: the tab's own sign-in page (it says where
/// to go back), or a full sign-in.
fn sign_in_url(tab: Option<&str>) -> String {
    tab.filter(|url| asks_sign_in(url)).unwrap_or(SIGN_IN).to_owned()
}

/// The sign-in window is done: a device key saved since it opened (`newest_key`
/// and `opened` in ms since the epoch), or signed in for a while with no
/// device verification under way.
fn done_signing_in(newest_key: u64, opened: u64, verifying: bool, settled: u64) -> bool {
    (newest_key > 0 && newest_key >= opened) || (!verifying && settled >= SETTLE_SECS)
}

/// claude.ai's mark of a device verification under way (a cookie it sets).
fn verifying(cookies: &str) -> bool {
    cookies.split(';').any(|cookie| cookie.trim_start().starts_with("elevated-auth-kind="))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

/// claude.ai asks to sign in: its sign-in page.
fn asks_sign_in(url: &str) -> bool {
    tauri::Url::parse(url).is_ok_and(|url| url.host_str() == Some("claude.ai") && url.path().starts_with("/login"))
}

/// Signed in: on a page of claude.ai that isn't part of signing in.
fn signed_in(url: &str) -> bool {
    tauri::Url::parse(url).is_ok_and(|url| {
        url.host_str() == Some("claude.ai") && !["/login", "/magic-link"].iter().any(|step| url.path().starts_with(step))
    })
}

/// An id the app made (a UUID): it names a folder and a view.
fn id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Where the page keeps its sign-in and cookies on Linux (elsewhere, the
/// browser's own profile, named by `profile_id`).
fn data_dir(id: &str) -> AppResult<PathBuf> {
    Ok(crate::paths::app_data_dir()?.join("claude-web").join(id))
}

/// The page's browser profile on Windows and macOS (macOS 14 or later:
/// before, the pages share one sign-in).
#[cfg_attr(target_os = "linux", allow(dead_code))]
fn profile_id(id: &str) -> [u8; 16] {
    uuid::Uuid::parse_str(id).map(|uuid| uuid.into_bytes()).unwrap_or_else(|_| {
        let mut bytes = [0u8; 16];
        for (i, b) in id.bytes().enumerate() {
            bytes[i % 16] ^= b;
        }
        bytes
    })
}

fn find(settings: &Settings, id: &str) -> AppResult<ClaudeWeb> {
    settings
        .claude_web
        .iter()
        .find(|profile| profile.id == id)
        .cloned()
        .ok_or_else(|| AppError::NotFound(format!("no claude.ai tab {id:?}")))
}

fn name_ok(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::Validation("give it a name (80 characters at most)".into()));
    }
    Ok(name.to_owned())
}

fn failed(err: impl std::fmt::Display) -> AppError {
    AppError::Io(std::io::Error::other(err.to_string()))
}

/// A place in the main window, in CSS pixels.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Place {
    fn ok(self) -> Place {
        let fix = |v: f64| if v.is_finite() { v.max(0.0) } else { 0.0 };
        Place { x: fix(self.x), y: fix(self.y), width: fix(self.width).max(1.0), height: fix(self.height).max(1.0) }
    }
}

/// Shows the page at `place`, making it the first time.
pub fn place(app: &AppHandle, id: &str, place: Place) -> AppResult<()> {
    let place = place.ok();
    if view::exists(app, id)? {
        view::place(app, id, place)
    } else {
        // Checked: an account of the settings.
        find(&settings::load()?, id)?;
        view::build(app, id, place)
    }
}

/// Out of sight (its tab or page is): it stays signed in and where it was.
pub fn hide(app: &AppHandle, id: &str) -> AppResult<()> {
    view::hide(app, id)
}

/// The tab is closed: the page goes (the sign-in stays).
pub fn close(app: &AppHandle, id: &str) -> AppResult<()> {
    view::close(app, id)
}

/// The account's sign-in window: claude.ai, filling it, signs in there.
pub fn sign_in(app: &AppHandle, id: &str) -> AppResult<()> {
    find(&settings::load()?, id)?;
    view::sign_in(app, id)
}

/// Back to claude.ai/code, or the same page again.
pub fn go(app: &AppHandle, id: &str, home: bool) -> AppResult<()> {
    view::go(app, id, home)
}

/// The page's address, for the computer's browser.
pub fn url(app: &AppHandle, id: &str) -> AppResult<String> {
    Ok(view::url(app, id)?.unwrap_or_else(|| HOME.into()))
}

/// A new account: `name` is what the app shows, `email` the account it is
/// for, when known (opened from an account's page).
pub fn add(name: &str, email: Option<&str>) -> AppResult<(Settings, ClaudeWeb)> {
    let mut settings = settings::load()?;
    let profile = ClaudeWeb {
        id: uuid::Uuid::new_v4().to_string(),
        name: name_ok(name)?,
        email: email.map(str::trim).filter(|email| !email.is_empty()).map(str::to_owned),
        color: None,
    };
    settings.claude_web.push(profile.clone());
    Ok((settings::save(&settings)?, profile))
}

pub fn rename(id: &str, name: &str) -> AppResult<Settings> {
    let name = name_ok(name)?;
    let mut settings = settings::load()?;
    let profile = settings
        .claude_web
        .iter_mut()
        .find(|profile| profile.id == id)
        .ok_or_else(|| AppError::NotFound(format!("no claude.ai tab {id:?}")))?;
    profile.name = name;
    settings::save(&settings)
}

/// Gives the account its color (#rrggbb).
pub fn set_color(id: &str, color: &str) -> AppResult<Settings> {
    let color = color_ok(color)?;
    let mut settings = settings::load()?;
    let profile = settings
        .claude_web
        .iter_mut()
        .find(|profile| profile.id == id)
        .ok_or_else(|| AppError::NotFound(format!("no claude.ai tab {id:?}")))?;
    profile.color = Some(color);
    settings::save(&settings)
}

/// A #rrggbb color, in lower case.
fn color_ok(color: &str) -> AppResult<String> {
    let hex = color.len() == 7 && color.starts_with('#') && color[1..].bytes().all(|b| b.is_ascii_hexdigit());
    if !hex {
        return Err(AppError::Validation(format!("{color:?} isn't a #rrggbb color")));
    }
    Ok(color.to_ascii_lowercase())
}

/// Forgets the account and its sign-in.
pub fn remove(app: &AppHandle, id: &str) -> AppResult<Settings> {
    if !id_ok(id) {
        return Err(AppError::Validation(format!("{id:?} isn't a claude.ai tab")));
    }
    let mut settings = settings::load()?;
    find(&settings, id)?;
    view::forget(app, id)?;
    settings.claude_web.retain(|profile| profile.id != id);
    let saved = settings::save(&settings)?;
    // Linux: the browser lets go of its folder a moment after the page goes.
    let dir = data_dir(id)?;
    std::thread::spawn(move || {
        for _ in 0..10 {
            if !dir.exists() || std::fs::remove_dir_all(&dir).is_ok() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    });
    Ok(saved)
}

/// Linux: a WebKitGTK view of our own, in the container where Tauri lays its
/// webviews (a `gtk::Fixed` of the main window), and the sign-in window that
/// shares its browser data. GTK lives on the main thread: each call goes
/// there and waits for the answer.
#[cfg(target_os = "linux")]
mod view {
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;
    use std::rc::Rc;
    use std::sync::mpsc;

    use gtk::prelude::*;
    use gtk::{gio, glib};
    use tauri::{AppHandle, Manager};
    use tauri_plugin_opener::OpenerExt;
    use webkit2gtk::{
        CookieManagerExt, CookiePersistentStorage, SettingsExt, URIRequestExt, WebContext, WebView, WebViewExt,
        WebsiteDataManager, WebsiteDataManagerExt,
    };

    use super::{asks_sign_in, data_dir, done_signing_in, failed, now_ms, sign_in_url, signed_in, verifying, Place, HOME};
    use crate::error::{AppError, AppResult};

    /// An account's page in its tab, its browser data, and its sign-in
    /// window while it is open.
    struct Page {
        view: WebView,
        context: WebContext,
        sign_in: Option<gtk::Window>,
    }

    thread_local! {
        /// The pages, by account id (main thread only).
        static PAGES: RefCell<HashMap<String, Page>> = RefCell::new(HashMap::new());
    }

    /// Runs `work` on the main thread, and gives back its answer.
    fn on_main<T: Send + 'static>(app: &AppHandle, work: impl FnOnce(&AppHandle) -> AppResult<T> + Send + 'static) -> AppResult<T> {
        let (tx, rx) = mpsc::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let _ = tx.send(work(&handle));
        })
        .map_err(failed)?;
        rx.recv().map_err(failed)?
    }

    /// `look` at the page of `id`, if there is one (borrowed only meanwhile:
    /// no GTK call in there, its signals could come back here).
    fn with_page<T>(id: &str, look: impl FnOnce(&mut Page) -> T) -> Option<T> {
        PAGES.with(|pages| pages.borrow_mut().get_mut(id).map(look))
    }

    fn page(id: &str) -> Option<WebView> {
        with_page(id, |page| page.view.clone())
    }

    fn missing(id: &str) -> AppError {
        AppError::NotFound(format!("no claude.ai tab {id:?}"))
    }

    fn put(fixed: &gtk::Fixed, page: &WebView, place: Place) {
        page.set_size_request(place.width.round() as i32, place.height.round() as i32);
        fixed.move_(page, place.x.round() as i32, place.y.round() as i32);
    }

    /// A view on the account's browser data. Links to a new tab go to the
    /// computer's browser.
    fn new_view(app: &AppHandle, context: &WebContext) -> WebView {
        let view = WebView::with_context(context);
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_webgl(true);
        }
        let opener = app.clone();
        view.connect_create(move |_, action| {
            let action = action.clone();
            let url = action.request().and_then(|request| request.uri()).map(|uri| uri.to_string());
            if let Some(url) = url.filter(|url| ["http://", "https://", "mailto:"].iter().any(|scheme| url.starts_with(scheme))) {
                let _ = opener.opener().open_url(url, None::<&str>);
            }
            None
        });
        view
    }

    pub fn exists(app: &AppHandle, id: &str) -> AppResult<bool> {
        let id = id.to_owned();
        on_main(app, move |_| Ok(page(&id).is_some()))
    }

    pub fn build(app: &AppHandle, id: &str, place: Place) -> AppResult<()> {
        let id = id.to_owned();
        let dir = data_dir(&id)?;
        on_main(app, move |app| {
            if page(&id).is_some() {
                return Ok(());
            }
            let main = app.get_window("main").ok_or_else(|| AppError::NotFound("no main window".into()))?;
            // Tauri's container of the webviews: the main window's only `gtk::Fixed`.
            let fixed = main
                .default_vbox()
                .map_err(failed)?
                .children()
                .into_iter()
                .find_map(|child| child.downcast::<gtk::Fixed>().ok())
                .ok_or_else(|| AppError::NotFound("no place for the claude.ai page in the window".into()))?;
            let dir = dir.to_string_lossy();
            let data = WebsiteDataManager::builder()
                .base_data_directory(&*dir)
                .base_cache_directory(&*dir)
                .build();
            if let Some(cookies) = data.cookie_manager() {
                cookies.set_persistent_storage(&format!("{dir}/cookies"), CookiePersistentStorage::Text);
            }
            let context = WebContext::builder().website_data_manager(&data).build();
            let view = new_view(app, &context);
            // claude.ai asks to sign in: in a window of its own (see `sign_in`).
            let (handle, account) = (app.clone(), id.clone());
            view.connect_uri_notify(move |view| {
                if let Some(uri) = view.uri().filter(|uri| asks_sign_in(uri)) {
                    open_sign_in(&handle, &account, Some(&uri));
                }
            });
            fixed.put(&view, 0, 0);
            put(&fixed, &view, place);
            view.load_uri(HOME);
            view.show();
            PAGES.with(|pages| pages.borrow_mut().insert(id, Page { view, context, sign_in: None }));
            Ok(())
        })
    }

    /// Run in the sign-in window's page (a world of its own): the newest
    /// device key claude.ai saved (its time, ms) and whether a device
    /// verification is under way. Opens claude.ai's key store only if it
    /// exists: making it here would leave it without its tables.
    const DEVICE_CHECK: &str = r#"
        let newest = 0;
        try {
          if (indexedDB.databases && (await indexedDB.databases()).some((db) => db.name === 'claude-device-binding')) {
            newest = await new Promise((done) => {
              const open = indexedDB.open('claude-device-binding');
              open.onupgradeneeded = () => open.transaction.abort();
              open.onerror = () => done(0);
              open.onsuccess = () => {
                const db = open.result;
                db.onversionchange = () => db.close();
                try {
                  const all = db.transaction('device_binding_keys').objectStore('device_binding_keys').getAll();
                  all.onsuccess = () => { db.close(); done(Math.max(0, ...all.result.map((key) => Number(key && key.createdAt) || 0))); };
                  all.onerror = () => { db.close(); done(0); };
                } catch { db.close(); done(0); }
              };
            });
          }
        } catch {}
        return `${newest} ${document.cookie}`;
    "#;

    /// The sign-in window of `id`: brought to the front, or opened on
    /// `from`, the tab's sign-in page (a full sign-in without it). Signed in,
    /// it closes once claude.ai has saved this browser's device key (see
    /// `done_signing_in`), and the tab goes where it got to. Main thread.
    fn open_sign_in(app: &AppHandle, id: &str, from: Option<&str>) {
        let Some(context) = with_page(id, |page| match &page.sign_in {
            Some(window) => Err(window.clone()),
            None => Ok(page.context.clone()),
        }) else {
            return;
        };
        let context = match context {
            Ok(context) => context,
            Err(open) => return open.present(),
        };
        let name = crate::settings::load()
            .ok()
            .and_then(|settings| super::find(&settings, id).ok())
            .map(|profile| profile.name)
            .unwrap_or_default();
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.set_title(&format!("Connexion à claude.ai · {name}"));
        window.set_default_size(960, 820);
        if let Some(main) = app.get_window("main").and_then(|main| main.gtk_window().ok()) {
            window.set_transient_for(Some(&main));
            window.set_position(gtk::WindowPosition::CenterOnParent);
        }
        let view = new_view(app, &context);
        window.add(&view);
        let opened = now_ms();
        // Where it got to, signed in: the tab goes there after.
        let landed: Rc<RefCell<Option<String>>> = Rc::default();
        let watching = Rc::new(Cell::new(false));
        let (seen, closing) = (landed.clone(), window.downgrade());
        view.connect_uri_notify(move |view| {
            let Some(uri) = view.uri().filter(|uri| signed_in(uri)) else {
                return;
            };
            *seen.borrow_mut() = Some(uri.to_string());
            if watching.replace(true) {
                return;
            }
            let (view, closing) = (view.downgrade(), closing.clone());
            let mut settled = 0;
            glib::timeout_add_seconds_local(1, move || {
                let (Some(view), Some(_)) = (view.upgrade(), closing.upgrade()) else {
                    return glib::ControlFlow::Break;
                };
                if !view.is_loading() {
                    settled += 1;
                }
                let (closing, settled) = (closing.clone(), settled);
                view.call_async_javascript_function(DEVICE_CHECK, None, Some("claude-manager"), None, None::<&gio::Cancellable>, move |result| {
                    let Ok(answer) = result.map(|value| value.to_string()) else {
                        return;
                    };
                    let (newest, cookies) = answer.split_once(' ').unwrap_or((&answer, ""));
                    if done_signing_in(newest.parse().unwrap_or(0), opened, verifying(cookies), settled) {
                        if let Some(window) = closing.upgrade() {
                            window.close();
                        }
                    }
                });
                glib::ControlFlow::Continue
            });
        });
        let account = id.to_owned();
        window.connect_destroy(move |_| {
            with_page(&account, |page| page.sign_in = None);
            if let (Some(url), Some(tab)) = (landed.borrow().clone(), page(&account)) {
                tab.load_uri(&url);
            }
        });
        view.load_uri(&sign_in_url(from));
        window.show_all();
        with_page(id, |page| page.sign_in = Some(window));
    }

    pub fn sign_in(app: &AppHandle, id: &str) -> AppResult<()> {
        let id = id.to_owned();
        on_main(app, move |app| {
            if page(&id).is_none() {
                return Err(missing(&id));
            }
            open_sign_in(app, &id, None);
            Ok(())
        })
    }

    pub fn place(app: &AppHandle, id: &str, place: Place) -> AppResult<()> {
        let id = id.to_owned();
        on_main(app, move |_| {
            let view = page(&id).ok_or_else(|| missing(&id))?;
            if let Some(fixed) = view.parent().and_then(|parent| parent.downcast::<gtk::Fixed>().ok()) {
                put(&fixed, &view, place);
            }
            view.show();
            Ok(())
        })
    }

    pub fn hide(app: &AppHandle, id: &str) -> AppResult<()> {
        let id = id.to_owned();
        on_main(app, move |_| {
            if let Some(view) = page(&id) {
                view.hide();
            }
            Ok(())
        })
    }

    pub fn close(app: &AppHandle, id: &str) -> AppResult<()> {
        let id = id.to_owned();
        on_main(app, move |_| {
            if let Some(page) = PAGES.with(|pages| pages.borrow_mut().remove(&id)) {
                page.view.stop_loading();
                if let Some(parent) = page.view.parent().and_then(|parent| parent.downcast::<gtk::Container>().ok()) {
                    parent.remove(&page.view);
                }
                if let Some(window) = page.sign_in {
                    window.close();
                }
            }
            Ok(())
        })
    }

    /// Its data is its folder, which the caller deletes: closing is enough.
    pub fn forget(app: &AppHandle, id: &str) -> AppResult<()> {
        close(app, id)
    }

    pub fn go(app: &AppHandle, id: &str, home: bool) -> AppResult<()> {
        let id = id.to_owned();
        on_main(app, move |_| {
            let view = page(&id).ok_or_else(|| missing(&id))?;
            if home {
                view.load_uri(HOME);
            } else {
                view.reload();
            }
            Ok(())
        })
    }

    pub fn url(app: &AppHandle, id: &str) -> AppResult<Option<String>> {
        let id = id.to_owned();
        on_main(app, move |_| Ok(page(&id).and_then(|view| view.uri()).map(|uri| uri.to_string())))
    }
}

/// Windows and macOS: a child webview of Tauri in the main window.
#[cfg(not(target_os = "linux"))]
mod view {
    use tauri::webview::WebviewBuilder;
    use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};
    use tauri_plugin_opener::OpenerExt;

    use super::{asks_sign_in, done_signing_in, failed, now_ms, profile_id, sign_in_url, signed_in, verifying, Place, HOME};
    use crate::error::{AppError, AppResult};

    fn label(id: &str) -> String {
        format!("claude-web-{id}")
    }

    fn sign_in_label(id: &str) -> String {
        format!("claude-sign-in-{id}")
    }

    fn webview(app: &AppHandle, id: &str) -> Option<Webview> {
        app.get_webview(&label(id))
    }

    fn missing(id: &str) -> AppError {
        AppError::NotFound(format!("no claude.ai tab {id:?}"))
    }

    pub fn exists(app: &AppHandle, id: &str) -> AppResult<bool> {
        Ok(webview(app, id).is_some())
    }

    fn make(app: &AppHandle, id: &str, place: Place) -> AppResult<Webview> {
        let main = app.get_window("main").ok_or_else(|| AppError::NotFound("no main window".into()))?;
        let opener = app.clone();
        let url = HOME.parse().map_err(|_| AppError::Validation("bad claude.ai address".into()))?;
        let (handle, account) = (app.clone(), id.to_owned());
        let builder = WebviewBuilder::new(label(id), WebviewUrl::External(url))
            .profile_identifier(profile_id(id))
            // claude.ai asks to sign in: in a window of its own. Made on
            // another thread: a window made in an event handler deadlocks on
            // Windows.
            .on_page_load(move |_, payload| {
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) && asks_sign_in(payload.url().as_str()) {
                    let (handle, account, from) = (handle.clone(), account.clone(), payload.url().to_string());
                    std::thread::spawn(move || {
                        let _ = open_sign_in(&handle, &account, Some(&from));
                    });
                }
            })
            // Links that open a new tab go to the computer's browser.
            .on_new_window(move |url, _| {
                if matches!(url.scheme(), "http" | "https" | "mailto") {
                    let _ = opener.opener().open_url(url.as_str(), None::<&str>);
                }
                tauri::webview::NewWindowResponse::Deny
            });
        main.add_child(builder, LogicalPosition::new(place.x, place.y), LogicalSize::new(place.width, place.height))
            .map_err(failed)
    }

    pub fn build(app: &AppHandle, id: &str, place: Place) -> AppResult<()> {
        make(app, id, place).map(|_| ())
    }

    pub fn sign_in(app: &AppHandle, id: &str) -> AppResult<()> {
        open_sign_in(app, id, None)
    }

    /// The sign-in window, on the same profile: brought to the front, or
    /// opened on `from`, the tab's sign-in page (a full sign-in without it).
    /// Signed in, it closes once claude.ai asks for no device verification
    /// (see `done_signing_in`: its device key isn't readable from here), or
    /// when closed, and the tab goes where it got to.
    fn open_sign_in(app: &AppHandle, id: &str, from: Option<&str>) -> AppResult<()> {
        if let Some(window) = app.get_webview_window(&sign_in_label(id)) {
            let _ = window.unminimize();
            return window.set_focus().map_err(failed);
        }
        let name = crate::settings::load()
            .ok()
            .and_then(|settings| super::find(&settings, id).ok())
            .map(|profile| profile.name)
            .unwrap_or_default();
        let opener = app.clone();
        let url = sign_in_url(from).parse().map_err(|_| AppError::Validation("bad claude.ai address".into()))?;
        let window = tauri::WebviewWindowBuilder::new(app, sign_in_label(id), WebviewUrl::External(url))
            .title(format!("Connexion à claude.ai · {name}"))
            .inner_size(960.0, 820.0)
            .profile_identifier(profile_id(id))
            .on_new_window(move |url, _| {
                if matches!(url.scheme(), "http" | "https" | "mailto") {
                    let _ = opener.opener().open_url(url.as_str(), None::<&str>);
                }
                tauri::webview::NewWindowResponse::Deny
            })
            .build()
            .map_err(failed)?;
        // claude.ai moves on without loading a page: its address, now and then.
        let (handle, account, opened) = (app.clone(), id.to_owned(), now_ms());
        let claude = HOME.parse::<tauri::Url>().map_err(|_| AppError::Validation("bad claude.ai address".into()))?;
        std::thread::spawn(move || {
            let (mut landed, mut settled) = (None::<tauri::Url>, 0);
            loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
                let Ok(url) = window.url() else { break };
                if !signed_in(url.as_str()) {
                    continue;
                }
                landed = Some(url);
                settled += 1;
                let cookies = window.cookies_for_url(claude.clone()).unwrap_or_default();
                let cookies = cookies.iter().map(|cookie| format!("{}={}", cookie.name(), cookie.value())).collect::<Vec<_>>().join("; ");
                if done_signing_in(0, opened, verifying(&cookies), settled) {
                    let _ = window.close();
                    break;
                }
            }
            if let (Some(url), Some(tab)) = (landed, webview(&handle, &account)) {
                let _ = tab.navigate(url);
            }
        });
        Ok(())
    }

    pub fn place(app: &AppHandle, id: &str, place: Place) -> AppResult<()> {
        let page = webview(app, id).ok_or_else(|| missing(id))?;
        page.set_bounds(tauri::Rect {
            position: LogicalPosition::new(place.x, place.y).into(),
            size: LogicalSize::new(place.width, place.height).into(),
        })
        .map_err(failed)?;
        page.show().map_err(failed)
    }

    pub fn hide(app: &AppHandle, id: &str) -> AppResult<()> {
        match webview(app, id) {
            Some(page) => page.hide().map_err(failed),
            None => Ok(()),
        }
    }

    pub fn close(app: &AppHandle, id: &str) -> AppResult<()> {
        if let Some(window) = app.get_webview_window(&sign_in_label(id)) {
            let _ = window.close();
        }
        match webview(app, id) {
            Some(page) => page.close().map_err(failed),
            None => Ok(()),
        }
    }

    /// The page clears its own data (the only way on macOS), then goes.
    pub fn forget(app: &AppHandle, id: &str) -> AppResult<()> {
        let page = match webview(app, id) {
            Some(page) => Some(page),
            None => make(app, id, Place { x: 0.0, y: 0.0, width: 1.0, height: 1.0 }).ok().inspect(|page| {
                let _ = page.hide();
            }),
        };
        if let Some(page) = page {
            let _ = page.clear_all_browsing_data();
            let _ = page.close();
        }
        Ok(())
    }

    pub fn go(app: &AppHandle, id: &str, home: bool) -> AppResult<()> {
        let page = webview(app, id).ok_or_else(|| missing(id))?;
        if home {
            page.navigate(HOME.parse().map_err(|_| AppError::Validation("bad claude.ai address".into()))?)
                .map_err(failed)
        } else {
            page.reload().map_err(failed)
        }
    }

    pub fn url(app: &AppHandle, id: &str) -> AppResult<Option<String>> {
        Ok(match webview(app, id) {
            Some(page) => Some(page.url().map_err(failed)?.to_string()),
            None => None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_app_ids_only() {
        assert!(id_ok("3f2c9a1e-8b7d-4c6e-9f00-1234567890ab"));
        assert!(!id_ok(""));
        assert!(!id_ok("../secrets"));
        assert!(!id_ok("a/b"));
    }

    #[test]
    fn a_uuid_is_its_own_profile() {
        let id = "3f2c9a1e-8b7d-4c6e-9f00-1234567890ab";
        assert_eq!(profile_id(id), uuid::Uuid::parse_str(id).unwrap().into_bytes());
        assert_ne!(profile_id("a"), profile_id("b"));
    }

    #[test]
    fn wants_a_name() {
        assert!(name_ok("  ").is_err());
        assert_eq!(name_ok(" Perso ").unwrap(), "Perso");
    }

    #[test]
    fn knows_when_claude_asks_to_sign_in_and_when_it_is_done() {
        assert!(asks_sign_in("https://claude.ai/login?from=logout&reauth=1&returnTo=%2Fcode%3F"));
        assert!(!asks_sign_in("https://claude.ai/code"));
        assert!(!asks_sign_in("https://evil.example/login"));
        assert!(signed_in("https://claude.ai/code"));
        assert!(signed_in("https://claude.ai/new"));
        assert!(!signed_in("https://claude.ai/login"));
        assert!(!signed_in("https://claude.ai/magic-link#abc"));
        assert!(!signed_in("https://accounts.google.com/o/oauth2"));
    }

    #[test]
    fn signs_in_where_the_tab_was_asked_to() {
        let asked = "https://claude.ai/login?reauth=1&returnTo=%2Fcode%2Fsession_01";
        assert_eq!(sign_in_url(Some(asked)), asked);
        assert_eq!(sign_in_url(Some("https://evil.example/login")), SIGN_IN);
        assert_eq!(sign_in_url(None), SIGN_IN);
    }

    #[test]
    fn waits_for_the_device_key_while_claude_verifies_the_device() {
        let opened = 1_000_000;
        // A key saved since the window opened: done.
        assert!(done_signing_in(opened + 5, opened, true, 1));
        // An older key, a verification under way: not yet, however long.
        assert!(!done_signing_in(opened - 5, opened, true, 600));
        // No verification asked: a few seconds signed in.
        assert!(!done_signing_in(0, opened, false, SETTLE_SECS - 1));
        assert!(done_signing_in(0, opened, false, SETTLE_SECS));
        assert!(verifying("a=1; elevated-auth-kind=untrusted_device; b=2"));
        assert!(verifying("elevated-auth-kind=untrusted_device"));
        assert!(!verifying("a=1; not-elevated-auth-kind=x"));
    }

    #[test]
    fn takes_only_rrggbb_colors() {
        assert_eq!(color_ok("#A0b1C2").unwrap(), "#a0b1c2");
        for bad in ["a0b1c2", "#a0b1c", "#a0b1c2f", "#ggb1c2", "red", ""] {
            assert!(color_ok(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn keeps_places_sane() {
        let place = Place { x: -3.0, y: f64::NAN, width: 0.0, height: 200.0 }.ok();
        assert_eq!((place.x, place.y, place.width, place.height), (0.0, 0.0, 1.0, 200.0));
    }
}
