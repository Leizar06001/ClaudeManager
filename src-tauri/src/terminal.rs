//! Terminals inside the app: a real PTY (ConPTY on Windows) running ssh (or
//! `wsl.exe`), and Alacritty's terminal engine (the one Zed uses) keeping
//! the screen. The page draws what it is sent: the visible rows as runs of
//! styled text, a few times a second at most, and sends keys back.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use alacritty_terminal::event::{Event, EventListener, WindowSize};
use alacritty_terminal::event_loop::{EventLoop, EventLoopSender, Msg};
use alacritty_terminal::grid::{Dimensions, Scroll};
use alacritty_terminal::sync::FairMutex;
use alacritty_terminal::term::cell::Flags;
use alacritty_terminal::term::test::TermSize;
use alacritty_terminal::term::{self, Term, TermMode};
use alacritty_terminal::tty;
use alacritty_terminal::vte::ansi::{Color, CursorShape, NamedColor, Rgb};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::error::{AppError, AppResult};

/// The page's colors, for programs that ask (Claude Code, vim: light or dark?).
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct Theme {
    pub foreground: [u8; 3],
    pub background: [u8; 3],
}

/// Where the page's events go: the app, or a test.
type Sink = Arc<dyn Fn(&'static str, serde_json::Value) + Send + Sync>;

fn app_sink(app: AppHandle) -> Sink {
    Arc::new(move |event, payload| {
        let _ = app.emit(event, payload);
    })
}

/// Hands the engine's news to the page and its answers to the program.
#[derive(Clone)]
struct Listener {
    id: u64,
    emit: Sink,
    wake: Sender<()>,
    pty: Arc<OnceLock<EventLoopSender>>,
    theme: Theme,
}

impl Listener {
    fn write(&self, text: String) {
        if let Some(pty) = self.pty.get() {
            let _ = pty.send(Msg::Input(Cow::Owned(text.into_bytes())));
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Said<'a> {
    id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<i32>,
}

impl Listener {
    fn say(&self, event: &'static str, said: Said<'_>) {
        if let Ok(payload) = serde_json::to_value(said) {
            (self.emit)(event, payload);
        }
    }
}

impl EventListener for Listener {
    fn send_event(&self, event: Event) {
        let said = |title, text, code| Said { id: self.id, title, text, code };
        match event {
            Event::Wakeup => {
                let _ = self.wake.send(());
            }
            Event::Title(title) => {
                self.say("terminal-title", said(Some(&title), None, None));
            }
            Event::ResetTitle => {
                self.say("terminal-title", said(Some(""), None, None));
            }
            Event::PtyWrite(text) => self.write(text),
            Event::ColorRequest(index, answer) => {
                let [r, g, b] = match index {
                    257 => self.theme.background,
                    _ => self.theme.foreground,
                };
                self.write(answer(Rgb { r, g, b }));
            }
            // OSC 52 (tmux, vim): the page puts it in the clipboard.
            Event::ClipboardStore(_, text) => {
                self.say("terminal-copy", said(None, Some(&text), None));
            }
            Event::Bell => {
                self.say("terminal-bell", said(None, None, None));
            }
            Event::ChildExit(status) => {
                self.say("terminal-exit", said(None, None, status.code()));
                let _ = self.wake.send(());
            }
            Event::Exit => {
                let _ = self.wake.send(());
            }
            _ => {}
        }
    }
}

struct Session {
    term: Arc<FairMutex<Term<Listener>>>,
    pty: EventLoopSender,
    wake: Sender<()>,
}

fn sessions() -> &'static Mutex<HashMap<u64, Session>> {
    static SESSIONS: OnceLock<Mutex<HashMap<u64, Session>>> = OnceLock::new();
    SESSIONS.get_or_init(Default::default)
}

/// A run of cells with the same look. `f`: bold 1, italic 2, underline 4,
/// strikeout 8, dim 16, inverse 32, hidden 64. Colors: `#rrggbb`, or `pN`
/// for the page's palette entry N; none for the default.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Run {
    pub t: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fg: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bg: Option<String>,
    #[serde(skip_serializing_if = "is_zero")]
    pub f: u8,
}

fn is_zero(flags: &u8) -> bool {
    *flags == 0
}

/// What the page needs to draw the terminal and to speak to it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub id: u64,
    pub rows: Vec<Vec<Run>>,
    pub columns: usize,
    /// Where the cursor is on the rows sent, unless hidden or scrolled away.
    pub cursor: Option<(usize, usize)>,
    pub cursor_shape: &'static str,
    /// Lines scrolled back from the bottom, and how many there are.
    pub offset: usize,
    pub history: usize,
    pub app_cursor: bool,
    pub bracketed_paste: bool,
    pub alt_screen: bool,
    /// The program takes the mouse (SGR reports); wheel included.
    pub mouse: bool,
    pub alternate_scroll: bool,
}

fn color(color: Color, colors: &term::color::Colors) -> Option<String> {
    let index = match color {
        Color::Spec(Rgb { r, g, b }) => return Some(format!("#{r:02x}{g:02x}{b:02x}")),
        Color::Indexed(index) => index as usize,
        Color::Named(name) => match name as usize {
            index @ 0..=15 => index,
            dim if (NamedColor::DimBlack as usize..=NamedColor::DimWhite as usize).contains(&dim) => {
                dim - NamedColor::DimBlack as usize
            }
            _ => return None,
        },
    };
    // A program may have changed the palette (OSC 4).
    match colors[index] {
        Some(Rgb { r, g, b }) => Some(format!("#{r:02x}{g:02x}{b:02x}")),
        None => Some(format!("p{index}")),
    }
}

fn flags(cell: Flags) -> u8 {
    let mut out = 0;
    for (flag, bit) in [
        (Flags::BOLD, 1),
        (Flags::ITALIC, 2),
        (Flags::ALL_UNDERLINES, 4),
        (Flags::STRIKEOUT, 8),
        (Flags::DIM, 16),
        (Flags::INVERSE, 32),
        (Flags::HIDDEN, 64),
        // Takes two cells: the page draws it that wide, whatever the font.
        (Flags::WIDE_CHAR, 128),
    ] {
        if cell.intersects(flag) {
            out |= bit;
        }
    }
    out
}

/// The visible screen, as the page draws it.
fn frame(id: u64, term: &Term<Listener>) -> Frame {
    let content = term.renderable_content();
    let offset = content.display_offset;
    let screen = term.screen_lines();
    let mut rows: Vec<Vec<Run>> = vec![Vec::new(); screen];
    for indexed in content.display_iter {
        let cell = indexed.cell;
        if cell.flags.intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) {
            continue;
        }
        let row = indexed.point.line.0 + offset as i32;
        let Some(runs) = usize::try_from(row).ok().and_then(|row| rows.get_mut(row)) else { continue };
        let (fg, bg, f) = (color(cell.fg, content.colors), color(cell.bg, content.colors), flags(cell.flags));
        let mut text = String::from(cell.c);
        if let Some(extra) = cell.zerowidth() {
            text.extend(extra);
        }
        match runs.last_mut() {
            Some(run) if run.fg == fg && run.bg == bg && run.f == f => run.t.push_str(&text),
            _ => runs.push(Run { t: text, fg, bg, f }),
        }
    }
    // Trailing blanks in the default look: nothing to draw.
    for runs in &mut rows {
        if let Some(run) = runs.last_mut() {
            if run.bg.is_none() && run.f & 32 == 0 {
                let kept = run.t.trim_end_matches(' ').len();
                run.t.truncate(kept);
            }
        }
        if runs.last().is_some_and(|run| run.t.is_empty()) {
            runs.pop();
        }
    }
    let mode = content.mode;
    let cursor = content.cursor;
    let shown = cursor.shape != CursorShape::Hidden && mode.contains(TermMode::SHOW_CURSOR);
    let cursor_row = cursor.point.line.0 + offset as i32;
    Frame {
        id,
        rows,
        columns: term.columns(),
        cursor: (shown && cursor_row >= 0 && (cursor_row as usize) < screen).then(|| (cursor_row as usize, cursor.point.column.0)),
        cursor_shape: match cursor.shape {
            CursorShape::Underline => "underline",
            CursorShape::Beam => "beam",
            CursorShape::HollowBlock => "hollow",
            _ => "block",
        },
        offset,
        history: term.history_size(),
        app_cursor: mode.contains(TermMode::APP_CURSOR),
        bracketed_paste: mode.contains(TermMode::BRACKETED_PASTE),
        alt_screen: mode.contains(TermMode::ALT_SCREEN),
        mouse: mode.intersects(TermMode::MOUSE_MODE) && mode.contains(TermMode::SGR_MOUSE),
        alternate_scroll: mode.contains(TermMode::ALTERNATE_SCROLL),
    }
}

/// Sends frames while the terminal lives: at most one every 16 ms, and only
/// after the engine said something changed.
fn draw_loop(id: u64, emit: Sink, term: Arc<FairMutex<Term<Listener>>>, wake: Receiver<()>) {
    while wake.recv().is_ok() {
        std::thread::sleep(Duration::from_millis(16));
        while wake.try_recv().is_ok() {}
        if !sessions().lock().map(|all| all.contains_key(&id)).unwrap_or(false) {
            return;
        }
        let frame = frame(id, &term.lock());
        if let Ok(payload) = serde_json::to_value(frame) {
            emit("terminal-frame", payload);
        }
    }
}

fn window_size(columns: u16, rows: u16) -> WindowSize {
    WindowSize { num_lines: rows, num_cols: columns, cell_width: 8, cell_height: 16 }
}

/// The size the page asks for, kept sane.
fn size(columns: u16, rows: u16) -> (u16, u16) {
    (columns.clamp(10, 500), rows.clamp(3, 200))
}

/// Start `program args` in a new terminal of `columns`×`rows`: its id.
pub fn open(app: AppHandle, program: &str, args: Vec<String>, columns: u16, rows: u16, theme: Theme) -> AppResult<u64> {
    open_with(app_sink(app), program, args, columns, rows, theme)
}

fn open_with(emit: Sink, program: &str, args: Vec<String>, columns: u16, rows: u16, theme: Theme) -> AppResult<u64> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (columns, rows) = size(columns, rows);
    let (wake, woken) = mpsc::channel();
    let pty_slot = Arc::new(OnceLock::new());
    let listener = Listener { id, emit: emit.clone(), wake: wake.clone(), pty: pty_slot.clone(), theme };
    let config = term::Config { scrolling_history: 10_000, ..Default::default() };
    let term = Arc::new(FairMutex::new(Term::new(
        config,
        &TermSize::new(columns as usize, rows as usize),
        listener.clone(),
    )));
    let options = tty::Options {
        shell: Some(tty::Shell::new(program.to_owned(), args)),
        working_directory: None,
        drain_on_exit: true,
        env: HashMap::from([
            ("TERM".to_owned(), "xterm-256color".to_owned()),
            ("COLORTERM".to_owned(), "truecolor".to_owned()),
        ]),
        #[cfg(windows)]
        escape_args: true,
    };
    let pty = tty::new(&options, window_size(columns, rows), id)
        .map_err(|err| AppError::Io(std::io::Error::other(format!("{program} : {err}"))))?;
    let event_loop = EventLoop::new(term.clone(), listener, pty, true, false)?;
    let sender = event_loop.channel();
    let _ = pty_slot.set(sender.clone());
    event_loop.spawn();
    sessions()
        .lock()
        .map_err(|_| AppError::Io(std::io::Error::other("terminals lock")))?
        .insert(id, Session { term: term.clone(), pty: sender, wake: wake.clone() });
    std::thread::spawn(move || draw_loop(id, emit, term, woken));
    let _ = wake.send(());
    Ok(id)
}

fn with<T>(id: u64, act: impl FnOnce(&Session) -> T) -> AppResult<T> {
    let all = sessions().lock().map_err(|_| AppError::Io(std::io::Error::other("terminals lock")))?;
    let session = all.get(&id).ok_or_else(|| AppError::NotFound(format!("terminal {id}")))?;
    Ok(act(session))
}

/// Keys typed (as the bytes a terminal sends), or text pasted.
pub fn input(id: u64, data: String) -> AppResult<()> {
    with(id, |session| {
        // Typing brings the view back down, as in any terminal.
        let mut term = session.term.lock();
        if term.grid().display_offset() != 0 {
            term.scroll_display(Scroll::Bottom);
            let _ = session.wake.send(());
        }
        drop(term);
        let _ = session.pty.send(Msg::Input(Cow::Owned(data.into_bytes())));
    })
}

pub fn resize(id: u64, columns: u16, rows: u16) -> AppResult<()> {
    let (columns, rows) = size(columns, rows);
    with(id, |session| {
        session.term.lock().resize(TermSize::new(columns as usize, rows as usize));
        let _ = session.pty.send(Msg::Resize(window_size(columns, rows)));
        let _ = session.wake.send(());
    })
}

/// Scroll the view through the history: lines up (positive) or down.
pub fn scroll(id: u64, lines: i32) -> AppResult<()> {
    with(id, |session| {
        session.term.lock().scroll_display(Scroll::Delta(lines));
        let _ = session.wake.send(());
    })
}

/// The current screen again (a page that just mounted).
pub fn redraw(id: u64) -> AppResult<()> {
    with(id, |session| {
        let _ = session.wake.send(());
    })
}

pub fn close(id: u64) -> AppResult<()> {
    let session = sessions()
        .lock()
        .map_err(|_| AppError::Io(std::io::Error::other("terminals lock")))?
        .remove(&id);
    if let Some(session) = session {
        let _ = session.pty.send(Msg::Shutdown);
        let _ = session.wake.send(());
    }
    Ok(())
}

pub fn close_all() {
    let ids: Vec<u64> = sessions().lock().map(|all| all.keys().copied().collect()).unwrap_or_default();
    for id in ids {
        let _ = close(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_go_to_the_page_palette_unless_changed() {
        let colors = term::color::Colors::default();
        assert_eq!(color(Color::Named(NamedColor::Red), &colors).as_deref(), Some("p1"));
        assert_eq!(color(Color::Named(NamedColor::DimBlue), &colors).as_deref(), Some("p4"));
        assert_eq!(color(Color::Named(NamedColor::Foreground), &colors), None);
        assert_eq!(color(Color::Indexed(208), &colors).as_deref(), Some("p208"));
        assert_eq!(color(Color::Spec(Rgb { r: 1, g: 2, b: 255 }), &colors).as_deref(), Some("#0102ff"));
    }

    /// For real, on this computer: a program in a PTY, its screen, keys sent.
    #[test]
    #[ignore]
    fn runs_a_program_in_a_pty() {
        let (tx, rx) = mpsc::channel::<(String, serde_json::Value)>();
        let tx = Mutex::new(tx);
        let sink: Sink = Arc::new(move |event, payload| {
            let _ = tx.lock().unwrap().send((event.to_owned(), payload));
        });
        let theme = Theme { foreground: [229, 231, 235], background: [17, 20, 24] };
        let (program, args) = if cfg!(windows) {
            ("wsl.exe", vec!["-d".to_owned(), "Ubuntu-22.04".to_owned(), "--exec".to_owned(), "bash".to_owned(), "--norc".to_owned(), "-i".to_owned()])
        } else {
            ("bash", vec!["--norc".to_owned(), "-i".to_owned()])
        };
        let id = open_with(sink, program, args, 80, 24, theme).unwrap();
        input(id, "printf '\\033[31mred\\033[0m %s\\n' $((6*7))\r".into()).unwrap();
        let started = std::time::Instant::now();
        let mut seen = String::new();
        while started.elapsed() < Duration::from_secs(20) {
            let Ok((event, payload)) = rx.recv_timeout(Duration::from_secs(1)) else { continue };
            if event != "terminal-frame" {
                continue;
            }
            let frame = payload.to_string();
            // ConPTY may draw the line again its own way: red text, then 42.
            if frame.contains("{\"fg\":\"p1\",\"t\":\"red") && frame.contains("42\"}") {
                println!("FRAME OK after {:?}", started.elapsed());
                close(id).unwrap();
                return;
            }
            seen = frame;
        }
        close(id).unwrap();
        panic!("no red 42 in the frames; last: {seen}");
    }

    #[test]
    fn looks_become_bits() {
        assert_eq!(flags(Flags::BOLD | Flags::INVERSE), 33);
        assert_eq!(flags(Flags::DOUBLE_UNDERLINE), 4);
        assert_eq!(flags(Flags::empty()), 0);
    }
}
