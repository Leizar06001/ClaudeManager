//! The files of a host, for the app's file explorer: folders listed, files
//! fetched and sent, renamed, deleted.
//!
//! Over SFTP: the system's OpenSSH logs in as the app's terminals do (same
//! user, key and options, `ssh -s … sftp`), and this module speaks SFTP
//! (version 3, what OpenSSH's sftp-server and Tailscale SSH serve) on ssh's
//! stdin and stdout. Paths travel as plain strings in its packets: no shell
//! ever reads one. One connection per host stays open while the explorer is
//! used, so going from folder to folder doesn't log in again; each transfer
//! has its own. Transfers stream, a chunk at a time between the file here
//! and the host, a few chunks in flight, never a whole file in memory; a
//! file lands under a temporary name and is renamed once complete, so a
//! cancelled or broken transfer leaves nothing half written.
//!
//! WSL machines have no SSH: there `wsl.exe --exec` runs the few commands
//! needed (`find`, `cat`, `mv`…) as the machine's user, each path its own
//! argument. The only scripts are constants that read them as "$1", "$2".
//!
//! This computer as a machine (Linux, macOS): its files are read and
//! written right here, by the app itself.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tauri::Emitter;

use crate::error::{AppError, AppResult};
use crate::remote::hosts::{HostList, RemoteHost};
use crate::remote::{self, secrets};

/// What an entry is; for a link, what it leads to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Dir,
    File,
    /// A device, a socket, a link that leads nowhere…
    Other,
}

/// One entry of a folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub kind: Kind,
    /// A symbolic link (`kind` says what it leads to).
    pub link: bool,
    /// Bytes.
    pub size: u64,
    /// Last change, unix seconds.
    pub modified: Option<i64>,
    /// Permission bits, as `chmod` takes them (`0o644`).
    pub mode: Option<u32>,
}

/// A folder of the host.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// Its full path, as the host resolves it.
    pub path: String,
    /// The user's home folder.
    pub home: String,
    pub entries: Vec<Entry>,
}

/// What a transfer moved.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Transferred {
    pub files: u32,
    pub bytes: u64,
}

// ---- Errors ----

/// Why something failed, before it's said to the window.
#[derive(Debug)]
enum Fail {
    /// The host refused, about `path`.
    Said { why: Why, path: String, said: String },
    /// The connection broke, or never opened: why, for the user.
    Lost(String),
    /// What the window sent isn't a path or a name.
    Invalid(String),
    /// A file on this computer (its path is filled in by who knows it).
    Local(PathBuf, std::io::Error),
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Why {
    NotFound,
    Permission,
    Exists,
    NotDir,
    /// It changed while it was read.
    Changed,
    Other,
}

type Done<T> = Result<T, Fail>;

impl Fail {
    /// The error for the window: a short sentence, and a code it can test.
    fn into_error(self) -> AppError {
        let (code, message) = match self {
            Fail::Said { why: Why::NotFound, path, .. } => ("not_found", format!("Introuvable : {path}")),
            Fail::Said { why: Why::Permission, path, .. } => ("permission", format!("Permission refusée : {path}")),
            Fail::Said { why: Why::Exists, path, .. } => ("exists", format!("Existe déjà : {path}")),
            Fail::Said { why: Why::NotDir, path, .. } => ("not_dir", format!("Pas un dossier : {path}")),
            Fail::Said { why: Why::Changed, path, .. } => {
                ("failed", format!("{path} a changé pendant le téléchargement : réessaie."))
            }
            Fail::Said { why: Why::Other, path, said } if said.is_empty() => ("failed", format!("La machine refuse : {path}")),
            Fail::Said { why: Why::Other, path, said } => ("failed", format!("La machine refuse : {path} ({said})")),
            Fail::Lost(why) => ("ssh", why),
            Fail::Invalid(why) => return AppError::Validation(why),
            Fail::Local(path, err) => ("local", format!("Sur ce PC, {} : {}", path.display(), local_why(&err))),
            Fail::Cancelled => ("cancelled", "Annulé".to_owned()),
        };
        AppError::Remote { code: code.into(), message }
    }

    /// A local error that didn't know its file: `path`.
    fn at(self, path: &Path) -> Fail {
        match self {
            Fail::Local(known, err) if known.as_os_str().is_empty() => Fail::Local(path.to_path_buf(), err),
            other => other,
        }
    }
}

fn local_why(err: &std::io::Error) -> String {
    match err.kind() {
        std::io::ErrorKind::PermissionDenied => "permission refusée".to_owned(),
        std::io::ErrorKind::NotFound => "introuvable".to_owned(),
        std::io::ErrorKind::AlreadyExists => "existe déjà".to_owned(),
        std::io::ErrorKind::StorageFull => "disque plein".to_owned(),
        _ => err.to_string(),
    }
}

fn not_found(path: &str) -> Fail {
    Fail::Said { why: Why::NotFound, path: path.to_owned(), said: String::new() }
}

fn exists(path: &str) -> Fail {
    Fail::Said { why: Why::Exists, path: path.to_owned(), said: String::new() }
}

/// An error writing or reading the file here, whose path the caller adds.
fn local_err(err: std::io::Error) -> Fail {
    Fail::Local(PathBuf::new(), err)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ---- Paths ----

/// The longest path taken.
const PATH_MAX: usize = 4096;

/// Pure: a name in a folder: not empty, no `/`, not `.` or `..`, no NUL.
fn name_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 255 && name != "." && name != ".." && !name.contains(['/', '\0'])
}

/// Pure: a full path on the host: absolute, no NUL, not too long.
fn path_ok(path: &str) -> bool {
    path.starts_with('/') && path.len() <= PATH_MAX && !path.contains('\0')
}

/// Pure: a path acted on (sent, fetched, renamed, deleted): complete and
/// plain, as the host's listings give them: no `.` or `..`, no doubled or
/// trailing `/`. What was checked is what is acted on, and a trailing `/`
/// would lead through a link: `rm -r link/` empties the folder it leads to.
fn plain_ok(path: &str) -> bool {
    path_ok(path) && normalize(path) == path
}

fn plain(path: &str) -> Done<String> {
    if plain_ok(path) {
        Ok(path.to_owned())
    } else {
        Err(Fail::Invalid(format!("« {path} » : un chemin complet, sans . ni .. ni / à la fin")))
    }
}

/// Pure: a path typed or sent by the window: `~` is the home folder.
/// Not resolved: the host does that (`..`, links).
fn expand(path: &str, home: &str) -> Done<String> {
    let path = if path == "~" {
        home.to_owned()
    } else if let Some(rest) = path.strip_prefix("~/") {
        join(home, rest)
    } else {
        path.to_owned()
    };
    if path_ok(&path) {
        Ok(path)
    } else {
        Err(Fail::Invalid(format!("« {path} » : un chemin complet, qui commence par / ou ~")))
    }
}

/// Pure: `.` and `..` and doubled slashes taken out, without asking the
/// host (links aside, the same place).
fn normalize(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    format!("/{}", parts.join("/"))
}

/// Pure: `name` in the folder `dir`.
fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

/// Pure: the last name of a path.
fn base_name(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or_default()
}

/// Pure: the folder a path is in (`/` for `/` itself).
fn parent(path: &str) -> String {
    let path = normalize(path);
    match path.rsplit_once('/') {
        Some(("", _)) | None => "/".to_owned(),
        Some((dir, _)) => dir.to_owned(),
    }
}

/// Pure: the name a file has while it's sent: hidden, beside it.
fn part_name(name: &str) -> String {
    // Within 255 bytes, cut on a character.
    let mut cut = name.len().min(255 - ".cm-part".len() - 1);
    while !name.is_char_boundary(cut) {
        cut -= 1;
    }
    format!(".{}.cm-part", &name[..cut])
}

/// Pure: a name from the host as a file name this computer takes. On
/// Windows, what it forbids becomes `_`, and its device names (`CON`,
/// `NUL`…) get a `_` in front.
fn local_name(name: &str, windows: bool) -> String {
    let mut out: String = name
        .chars()
        .map(|c| {
            let forbidden = c == '/' || c == '\0' || (windows && (c.is_control() || "<>:\"\\|?*".contains(c)));
            if forbidden { '_' } else { c }
        })
        .collect();
    if windows {
        // No dot or space at the end.
        while out.ends_with(['.', ' ']) {
            out.pop();
        }
        let stem = out.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
        let numbered = |prefix: &str| {
            stem.strip_prefix(prefix)
                .is_some_and(|digit| digit.len() == 1 && matches!(digit.as_bytes()[0], b'1'..=b'9'))
        };
        if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || numbered("COM") || numbered("LPT") {
            out.insert(0, '_');
        }
    }
    if out.is_empty() || out == "." || out == ".." {
        out = "_".to_owned();
    }
    out
}

/// Pure: `name` numbered, for a copy beside the first: `notes (2).md`.
fn numbered(name: &str, n: u32) -> String {
    // The extension stays last; a name that starts with a dot has none.
    match name.rfind('.').filter(|dot| *dot > 0) {
        Some(dot) => format!("{} ({n}){}", &name[..dot], &name[dot..]),
        None => format!("{name} ({n})"),
    }
}

/// `name` in the folder `dir` here, numbered when that is taken: a
/// download never overwrites anything.
fn free_local(dir: &Path, name: &str, planned: &[PathBuf]) -> PathBuf {
    let taken = |path: &Path| path.symlink_metadata().is_ok() || planned.iter().any(|other| other == path);
    let first = dir.join(name);
    if !taken(&first) {
        return first;
    }
    (2..)
        .map(|n| dir.join(numbered(name, n)))
        .find(|path| !taken(path))
        .unwrap_or(first)
}

/// `path` with `.cm-part` after its name: where it's written until complete.
fn part_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".cm-part");
    path.with_file_name(name)
}

fn unix_seconds(time: SystemTime) -> Option<i64> {
    time.duration_since(SystemTime::UNIX_EPOCH).ok().and_then(|since| i64::try_from(since.as_secs()).ok())
}

fn system_time(seconds: i64) -> Option<SystemTime> {
    u64::try_from(seconds).ok().map(|seconds| SystemTime::UNIX_EPOCH + Duration::from_secs(seconds))
}

// ---- What the explorer needs of a host ----

/// The few things the explorer does on a host, over SFTP or in WSL.
trait Fs {
    /// The user's home folder.
    fn home(&mut self) -> Done<String>;
    /// The folder's resolved path and its entries.
    fn list(&mut self, dir: &str) -> Done<(String, Vec<Entry>)>;
    /// What is at `path` (a link itself, not what it leads to), `None` when nothing.
    fn lstat(&mut self, path: &str) -> Done<Option<Entry>>;
    fn mkdir(&mut self, path: &str) -> Done<()>;
    /// `replace`: over what is at `to`; else that fails when something is.
    fn rename(&mut self, from: &str, to: &str, replace: bool) -> Done<()>;
    /// A file, a link, or a folder with all it holds.
    fn remove_tree(&mut self, path: &str) -> Done<()>;
    /// The file's bytes into `to`; `step` is told each chunk's size, and stops it with false.
    fn read(&mut self, path: &str, to: &mut dyn Write, step: &mut dyn FnMut(u64) -> bool) -> Done<u64>;
    /// `from`'s bytes as the file `path` (made, or emptied first), with its mode and time.
    fn write(
        &mut self,
        from: &mut dyn Read,
        path: &str,
        mode: Option<u32>,
        modified: Option<i64>,
        step: &mut dyn FnMut(u64) -> bool,
    ) -> Done<u64>;
}

// ---- SFTP, version 3 ----

const INIT: u8 = 1;
const VERSION: u8 = 2;
const OPEN: u8 = 3;
const CLOSE: u8 = 4;
const READ: u8 = 5;
const WRITE: u8 = 6;
const LSTAT: u8 = 7;
const FSETSTAT: u8 = 10;
const OPENDIR: u8 = 11;
const READDIR: u8 = 12;
const REMOVE: u8 = 13;
const MKDIR: u8 = 14;
const RMDIR: u8 = 15;
const REALPATH: u8 = 16;
const STAT: u8 = 17;
const RENAME: u8 = 18;
const EXTENDED: u8 = 200;
const STATUS: u8 = 101;
const HANDLE: u8 = 102;
const DATA: u8 = 103;
const NAME: u8 = 104;
const ATTRS: u8 = 105;

const FX_OK: u32 = 0;
const FX_EOF: u32 = 1;
const FX_NO_SUCH_FILE: u32 = 2;
const FX_PERMISSION_DENIED: u32 = 3;

const ATTR_SIZE: u32 = 0x1;
const ATTR_UIDGID: u32 = 0x2;
const ATTR_PERMISSIONS: u32 = 0x4;
const ATTR_ACMODTIME: u32 = 0x8;
const ATTR_EXTENDED: u32 = 0x8000_0000;

const OPEN_READ: u32 = 0x1;
const OPEN_WRITE: u32 = 0x2;
const OPEN_CREAT: u32 = 0x8;
const OPEN_TRUNC: u32 = 0x10;

const S_IFMT: u32 = 0o170_000;
const S_IFDIR: u32 = 0o040_000;
const S_IFREG: u32 = 0o100_000;
const S_IFLNK: u32 = 0o120_000;

/// Bytes asked or sent at a time: what every server takes.
const CHUNK: u32 = 32 * 1024;
/// Chunks in flight at once: a transfer doesn't wait on each one's round trip.
const IN_FLIGHT: usize = 64;
/// The longest packet believed: OpenSSH sends 256 KiB at most.
const MAX_PACKET: usize = 1 << 20;

const CLOSED: &str = "La connexion SFTP s'est fermée.";
const NOISY: &str =
    "La machine écrit quelque chose à la connexion (un echo dans ~/.bashrc ?) : SFTP ne peut pas fonctionner.";

fn closed() -> Fail {
    Fail::Lost(CLOSED.to_owned())
}

fn garbled() -> Fail {
    Fail::Lost("Réponse SFTP illisible : connexion fermée.".to_owned())
}

/// A packet being written: its length goes first once it's complete.
struct Packet(Vec<u8>);

impl Packet {
    fn new(kind: u8) -> Packet {
        Packet(vec![0, 0, 0, 0, kind])
    }

    fn u32(mut self, value: u32) -> Packet {
        self.0.extend_from_slice(&value.to_be_bytes());
        self
    }

    fn u64(mut self, value: u64) -> Packet {
        self.0.extend_from_slice(&value.to_be_bytes());
        self
    }

    fn bytes(self, value: &[u8]) -> Packet {
        let mut packet = self.u32(value.len() as u32);
        packet.0.extend_from_slice(value);
        packet
    }

    fn str(self, value: &str) -> Packet {
        self.bytes(value.as_bytes())
    }

    fn attrs(self, attrs: &Attrs) -> Packet {
        let flags = attrs.size.map_or(0, |_| ATTR_SIZE)
            | attrs.perms.map_or(0, |_| ATTR_PERMISSIONS)
            | attrs.mtime.map_or(0, |_| ATTR_ACMODTIME);
        let mut packet = self.u32(flags);
        if let Some(size) = attrs.size {
            packet = packet.u64(size);
        }
        if let Some(perms) = attrs.perms {
            packet = packet.u32(perms);
        }
        if let Some(mtime) = attrs.mtime {
            // Access time, then change time.
            packet = packet.u32(mtime).u32(mtime);
        }
        packet
    }

    fn done(mut self) -> Vec<u8> {
        let length = (self.0.len() - 4) as u32;
        self.0[..4].copy_from_slice(&length.to_be_bytes());
        self.0
    }
}

/// The fields of a packet, read in order.
struct Fields<'a>(&'a [u8]);

impl<'a> Fields<'a> {
    fn take(&mut self, n: usize) -> Done<&'a [u8]> {
        if self.0.len() < n {
            return Err(garbled());
        }
        let (head, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(head)
    }

    fn u32(&mut self) -> Done<u32> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().expect("4 bytes")))
    }

    fn u64(&mut self) -> Done<u64> {
        Ok(u64::from_be_bytes(self.take(8)?.try_into().expect("8 bytes")))
    }

    fn bytes(&mut self) -> Done<&'a [u8]> {
        let length = self.u32()? as usize;
        self.take(length)
    }

    fn string(&mut self) -> Done<String> {
        Ok(String::from_utf8_lossy(self.bytes()?).into_owned())
    }

    fn attrs(&mut self) -> Done<Attrs> {
        let flags = self.u32()?;
        let mut attrs = Attrs::default();
        if flags & ATTR_SIZE != 0 {
            attrs.size = Some(self.u64()?);
        }
        if flags & ATTR_UIDGID != 0 {
            self.take(8)?;
        }
        if flags & ATTR_PERMISSIONS != 0 {
            attrs.perms = Some(self.u32()?);
        }
        if flags & ATTR_ACMODTIME != 0 {
            self.u32()?;
            attrs.mtime = Some(self.u32()?);
        }
        if flags & ATTR_EXTENDED != 0 {
            for _ in 0..self.u32()? {
                self.bytes()?;
                self.bytes()?;
            }
        }
        Ok(attrs)
    }
}

/// What SFTP says of a file.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Attrs {
    size: Option<u64>,
    perms: Option<u32>,
    mtime: Option<u32>,
}

impl Attrs {
    /// What it is, and whether it's a link.
    fn kind(&self) -> (Kind, bool) {
        match self.perms.map(|perms| perms & S_IFMT) {
            Some(S_IFDIR) => (Kind::Dir, false),
            Some(S_IFREG) => (Kind::File, false),
            Some(S_IFLNK) => (Kind::Other, true),
            _ => (Kind::Other, false),
        }
    }
}

/// Pure: a status's code and message.
fn status(body: &[u8]) -> Done<(u32, String)> {
    let mut fields = Fields(body);
    let code = fields.u32()?;
    // Old servers leave the message out.
    Ok((code, fields.string().unwrap_or_default()))
}

/// Pure: an answer that isn't the one hoped for, as a failure about `path`.
fn refused(kind: u8, body: &[u8], path: &str) -> Fail {
    if kind != STATUS {
        return garbled();
    }
    let Ok((code, said)) = status(body) else { return garbled() };
    let why = match code {
        FX_OK => return garbled(),
        FX_NO_SUCH_FILE => Why::NotFound,
        FX_PERMISSION_DENIED => Why::Permission,
        _ => Why::Other,
    };
    // OpenSSH says only "Failure" for most refusals: that adds nothing.
    let said = if said.eq_ignore_ascii_case("failure") { String::new() } else { said };
    Fail::Said { why, path: path.to_owned(), said }
}

/// The entries of a NAME answer.
fn names(body: &[u8]) -> Done<Vec<(String, Attrs)>> {
    let mut fields = Fields(body);
    let count = fields.u32()?;
    let mut names = Vec::new();
    for _ in 0..count {
        let name = fields.string()?;
        fields.bytes()?;
        names.push((name, fields.attrs()?));
    }
    Ok(names)
}

/// An SFTP conversation: requests written to `output`, answers read from `input`.
struct Sftp<R, W> {
    input: R,
    output: W,
    next: u32,
    /// The server renames over a file (`posix-rename@openssh.com`).
    posix_rename: bool,
    home: Option<String>,
}

impl<R: Read, W: Write> Sftp<R, W> {
    fn start(input: R, output: W) -> Done<Sftp<R, W>> {
        let mut sftp = Sftp { input, output, next: 1, posix_rename: false, home: None };
        sftp.send(Packet::new(INIT).u32(3))?;
        let (kind, body) = sftp.receive()?;
        if kind != VERSION {
            return Err(Fail::Lost(NOISY.to_owned()));
        }
        let mut fields = Fields(&body);
        fields.u32()?;
        while !fields.0.is_empty() {
            let name = fields.bytes()?;
            fields.bytes()?;
            if name == b"posix-rename@openssh.com" {
                sftp.posix_rename = true;
            }
        }
        Ok(sftp)
    }

    fn send(&mut self, packet: Packet) -> Done<()> {
        self.output
            .write_all(&packet.done())
            .and_then(|()| self.output.flush())
            .map_err(|_| closed())
    }

    /// The next packet: its kind, and the rest.
    fn receive(&mut self) -> Done<(u8, Vec<u8>)> {
        let mut length = [0u8; 4];
        self.input.read_exact(&mut length).map_err(|_| closed())?;
        let length = u32::from_be_bytes(length) as usize;
        // Text before the first packet (a login shell that talks) reads
        // as a huge length.
        if length == 0 || length > MAX_PACKET {
            return Err(Fail::Lost(NOISY.to_owned()));
        }
        let mut body = vec![0u8; length];
        self.input.read_exact(&mut body).map_err(|_| closed())?;
        let kind = body.remove(0);
        Ok((kind, body))
    }

    /// The next answer: its kind, the request it answers, the rest.
    fn answer(&mut self) -> Done<(u8, u32, Vec<u8>)> {
        let (kind, mut body) = self.receive()?;
        let id = Fields(&body).u32()?;
        body.drain(..4);
        Ok((kind, id, body))
    }

    fn id(&mut self) -> u32 {
        let id = self.next;
        self.next = self.next.wrapping_add(1);
        id
    }

    /// One request, and its answer.
    fn call(&mut self, kind: u8, fill: impl FnOnce(Packet) -> Packet) -> Done<(u8, Vec<u8>)> {
        let id = self.id();
        self.send(fill(Packet::new(kind).u32(id)))?;
        let (kind, answered, body) = self.answer()?;
        if answered != id {
            return Err(garbled());
        }
        Ok((kind, body))
    }

    /// A request answered by a status: done, or why not.
    fn simple(&mut self, kind: u8, path: &str, fill: impl FnOnce(Packet) -> Packet) -> Done<()> {
        let (answer, body) = self.call(kind, fill)?;
        match status(&body) {
            Ok((FX_OK, _)) if answer == STATUS => Ok(()),
            _ => Err(refused(answer, &body, path)),
        }
    }

    fn realpath(&mut self, path: &str) -> Done<String> {
        let (kind, body) = self.call(REALPATH, |packet| packet.str(path))?;
        if kind != NAME {
            return Err(refused(kind, &body, path));
        }
        names(&body)?.into_iter().next().map(|(name, _)| name).ok_or_else(garbled)
    }

    /// Its attributes (`follow`: a link's target's), `None` when nothing is there.
    fn stat(&mut self, path: &str, follow: bool) -> Done<Option<Attrs>> {
        let (kind, body) = self.call(if follow { STAT } else { LSTAT }, |packet| packet.str(path))?;
        if kind == ATTRS {
            return Fields(&body).attrs().map(Some);
        }
        match refused(kind, &body, path) {
            Fail::Said { why: Why::NotFound, .. } => Ok(None),
            fail => Err(fail),
        }
    }

    fn handle(&mut self, kind: u8, path: &str, fill: impl FnOnce(Packet) -> Packet) -> Done<Vec<u8>> {
        let (answer, body) = self.call(kind, fill)?;
        if answer != HANDLE {
            return Err(refused(answer, &body, path));
        }
        Ok(Fields(&body).bytes()?.to_vec())
    }

    fn close(&mut self, handle: &[u8], path: &str) -> Done<()> {
        self.simple(CLOSE, path, |packet| packet.bytes(handle))
    }

    /// The folder's entries, `.` and `..` left out (and any name that isn't one).
    fn read_dir(&mut self, path: &str) -> Done<Vec<(String, Attrs)>> {
        let handle = self.handle(OPENDIR, path, |packet| packet.str(path))?;
        let mut entries = Vec::new();
        let read = loop {
            let (kind, body) = match self.call(READDIR, |packet| packet.bytes(&handle)) {
                Ok(answer) => answer,
                Err(fail) => break Err(fail),
            };
            if kind == NAME {
                match names(&body) {
                    Ok(batch) => entries.extend(batch.into_iter().filter(|(name, _)| name_ok(name))),
                    Err(fail) => break Err(fail),
                }
                continue;
            }
            match status(&body) {
                Ok((FX_EOF, _)) if kind == STATUS => break Ok(()),
                _ => break Err(refused(kind, &body, path)),
            }
        };
        let closed = self.close(&handle, path);
        read?;
        closed?;
        Ok(entries)
    }

    /// An entry, from what its folder said of it; for a link, where it leads.
    fn entry(&mut self, dir: &str, name: String, attrs: Attrs) -> Entry {
        let (mut kind, link) = attrs.kind();
        let mut size = attrs.size.unwrap_or(0);
        if link {
            if let Ok(Some(target)) = self.stat(&join(dir, &name), true) {
                kind = target.kind().0;
                size = target.size.unwrap_or(size);
            }
        }
        Entry {
            name,
            kind,
            link,
            size,
            modified: attrs.mtime.map(i64::from),
            mode: attrs.perms.map(|perms| perms & 0o7777),
        }
    }

    fn remove_entry(&mut self, path: &str, attrs: Attrs) -> Done<()> {
        if attrs.kind() == (Kind::Dir, false) {
            for (name, attrs) in self.read_dir(path)? {
                self.remove_entry(&join(path, &name), attrs)?;
            }
            return self.simple(RMDIR, path, |packet| packet.str(path));
        }
        self.simple(REMOVE, path, |packet| packet.str(path))
    }

    /// The whole file, `IN_FLIGHT` reads asked ahead, written to `to` in
    /// order. A short answer is asked again for the rest; the end is the
    /// first offset answered with EOF. Stopping (an error, `step`) still
    /// reads the answers on their way: the connection stays usable.
    fn read_all(&mut self, handle: &[u8], path: &str, to: &mut dyn Write, step: &mut dyn FnMut(u64) -> bool) -> Done<u64> {
        let mut asked: HashMap<u32, (u64, u32)> = HashMap::new();
        let mut again: VecDeque<(u64, u32)> = VecDeque::new();
        let mut ahead: BTreeMap<u64, Vec<u8>> = BTreeMap::new();
        let mut next = 0u64;
        let mut end: Option<u64> = None;
        let mut written = 0u64;
        let mut stop: Option<Fail> = None;
        loop {
            while stop.is_none() && asked.len() < IN_FLIGHT {
                let (offset, length) = match again.pop_front() {
                    Some(range) => range,
                    None if end.is_none() => {
                        next += u64::from(CHUNK);
                        (next - u64::from(CHUNK), CHUNK)
                    }
                    None => break,
                };
                if end.is_some_and(|end| offset >= end) {
                    continue;
                }
                let id = self.id();
                self.send(Packet::new(READ).u32(id).bytes(handle).u64(offset).u32(length))?;
                asked.insert(id, (offset, length));
            }
            if asked.is_empty() {
                break;
            }
            let (kind, id, mut body) = self.answer()?;
            let (offset, length) = asked.remove(&id).ok_or_else(garbled)?;
            match kind {
                DATA => {
                    let size = Fields(&body).u32()? as usize;
                    if size != body.len() - 4 || size > length as usize {
                        return Err(garbled());
                    }
                    body.drain(..4);
                    if body.is_empty() {
                        end = Some(end.map_or(offset, |end| end.min(offset)));
                    } else {
                        if size < length as usize {
                            again.push_back((offset + size as u64, length - size as u32));
                        }
                        ahead.insert(offset, body);
                    }
                }
                STATUS if matches!(status(&body), Ok((FX_EOF, _))) => {
                    end = Some(end.map_or(offset, |end| end.min(offset)));
                }
                _ => {
                    if stop.is_none() {
                        stop = Some(refused(kind, &body, path));
                    }
                }
            }
            while stop.is_none() {
                let Some(data) = ahead.remove(&written) else { break };
                if let Err(err) = to.write_all(&data) {
                    stop = Some(local_err(err));
                    break;
                }
                written += data.len() as u64;
                if !step(data.len() as u64) {
                    stop = Some(Fail::Cancelled);
                }
            }
        }
        if let Some(fail) = stop {
            return Err(fail);
        }
        // A piece never came: the file changed under us (a log that grew
        // between two reads), or the server lies.
        if !ahead.is_empty() {
            return Err(Fail::Said { why: Why::Changed, path: path.to_owned(), said: String::new() });
        }
        Ok(written)
    }

    /// All of `from`, `IN_FLIGHT` writes ahead of their answers.
    fn write_all(&mut self, handle: &[u8], path: &str, from: &mut dyn Read, step: &mut dyn FnMut(u64) -> bool) -> Done<u64> {
        let mut asked: HashMap<u32, u64> = HashMap::new();
        let mut offset = 0u64;
        let mut read_all = false;
        let mut stop: Option<Fail> = None;
        let mut buffer = vec![0u8; CHUNK as usize];
        loop {
            while stop.is_none() && !read_all && asked.len() < IN_FLIGHT {
                let n = match fill(from, &mut buffer) {
                    Ok(n) => n,
                    Err(err) => {
                        stop = Some(local_err(err));
                        break;
                    }
                };
                read_all = n < buffer.len();
                if n == 0 {
                    break;
                }
                let id = self.id();
                self.send(Packet::new(WRITE).u32(id).bytes(handle).u64(offset).bytes(&buffer[..n]))?;
                asked.insert(id, n as u64);
                offset += n as u64;
            }
            if asked.is_empty() {
                break;
            }
            let (kind, id, body) = self.answer()?;
            let n = asked.remove(&id).ok_or_else(garbled)?;
            if kind != STATUS || !matches!(status(&body), Ok((FX_OK, _))) {
                if stop.is_none() {
                    stop = Some(refused(kind, &body, path));
                }
                continue;
            }
            if stop.is_none() && !step(n) {
                stop = Some(Fail::Cancelled);
            }
        }
        match stop {
            Some(fail) => Err(fail),
            None => Ok(offset),
        }
    }
}

/// As much of `from` as fits in `buffer`: less only at its end.
fn fill(from: &mut dyn Read, buffer: &mut [u8]) -> std::io::Result<usize> {
    let mut filled = 0;
    while filled < buffer.len() {
        match from.read(&mut buffer[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => {}
            Err(err) => return Err(err),
        }
    }
    Ok(filled)
}

impl<R: Read, W: Write> Fs for Sftp<R, W> {
    fn home(&mut self) -> Done<String> {
        if let Some(home) = &self.home {
            return Ok(home.clone());
        }
        // Where the server starts: the user's home.
        let home = self.realpath(".")?;
        self.home = Some(home.clone());
        Ok(home)
    }

    fn list(&mut self, dir: &str) -> Done<(String, Vec<Entry>)> {
        let path = self.realpath(dir)?;
        match self.stat(&path, true)? {
            None => return Err(not_found(&path)),
            Some(attrs) if attrs.kind().0 != Kind::Dir => {
                return Err(Fail::Said { why: Why::NotDir, path, said: String::new() });
            }
            Some(_) => {}
        }
        let mut entries = Vec::new();
        for (name, attrs) in self.read_dir(&path)? {
            entries.push(self.entry(&path, name, attrs));
        }
        Ok((path, entries))
    }

    fn lstat(&mut self, path: &str) -> Done<Option<Entry>> {
        let Some(attrs) = self.stat(path, false)? else { return Ok(None) };
        Ok(Some(self.entry(&parent(path), base_name(path).to_owned(), attrs)))
    }

    fn mkdir(&mut self, path: &str) -> Done<()> {
        // SFTP 3 says only "failure" when it's there already.
        if self.stat(path, false)?.is_some() {
            return Err(exists(path));
        }
        self.simple(MKDIR, path, |packet| packet.str(path).attrs(&Attrs::default()))
    }

    fn rename(&mut self, from: &str, to: &str, replace: bool) -> Done<()> {
        let there = self.stat(to, false)?.is_some();
        if there && !replace {
            return Err(exists(to));
        }
        if there && self.posix_rename {
            return self.simple(EXTENDED, from, |packet| packet.str("posix-rename@openssh.com").str(from).str(to));
        }
        if there {
            self.simple(REMOVE, to, |packet| packet.str(to))?;
        }
        self.simple(RENAME, from, |packet| packet.str(from).str(to))
    }

    fn remove_tree(&mut self, path: &str) -> Done<()> {
        let attrs = self.stat(path, false)?.ok_or_else(|| not_found(path))?;
        self.remove_entry(path, attrs)
    }

    fn read(&mut self, path: &str, to: &mut dyn Write, step: &mut dyn FnMut(u64) -> bool) -> Done<u64> {
        let handle = self.handle(OPEN, path, |packet| packet.str(path).u32(OPEN_READ).attrs(&Attrs::default()))?;
        let read = self.read_all(&handle, path, to, step);
        let closed = self.close(&handle, path);
        let bytes = read?;
        closed?;
        Ok(bytes)
    }

    fn write(
        &mut self,
        from: &mut dyn Read,
        path: &str,
        mode: Option<u32>,
        modified: Option<i64>,
        step: &mut dyn FnMut(u64) -> bool,
    ) -> Done<u64> {
        let attrs = Attrs { perms: mode, ..Attrs::default() };
        let flags = OPEN_WRITE | OPEN_CREAT | OPEN_TRUNC;
        let handle = self.handle(OPEN, path, |packet| packet.str(path).u32(flags).attrs(&attrs))?;
        let written = self.write_all(&handle, path, from, step);
        if written.is_ok() {
            // The file's own time, as on this computer (not essential).
            if let Some(mtime) = modified.and_then(|time| u32::try_from(time).ok()) {
                let times = Attrs { mtime: Some(mtime), ..Attrs::default() };
                let _ = self.simple(FSETSTAT, path, |packet| packet.bytes(&handle).attrs(&times));
            }
        }
        let closed = self.close(&handle, path);
        let bytes = written?;
        closed?;
        Ok(bytes)
    }
}

// ---- Over ssh ----

/// A child process killed when dropped: no ssh is ever left running unseen.
struct Reaped(Child);

impl Drop for Reaped {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// An SFTP connection through the system's ssh, which ends with it.
struct Session {
    sftp: Sftp<BufReader<ChildStdout>, ChildStdin>,
    // After `sftp`: its stdin closes first, which ends ssh on its own.
    _ssh: Reaped,
}

/// Pure: ssh's words for an SFTP connection; `login` is what
/// [`crate::ssh::login_words`] gives (`…options -- user@host`).
fn sftp_words(login: Vec<String>) -> Vec<String> {
    let mut words: Vec<String> = [
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=8",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=3",
        // Nothing else rides along: no forwards from ~/.ssh/config, no
        // agent, no X11.
        "-o",
        "ClearAllForwardings=yes",
        "-a",
        "-x",
        // Nor what ~/.ssh/config may add for a terminal (`RequestTTY`,
        // `RemoteCommand tmux …`, `LocalCommand`): a terminal mangles SFTP's
        // bytes, and a remote command keeps ssh from starting at all.
        "-T",
        "-o",
        "RemoteCommand=none",
        "-o",
        "PermitLocalCommand=no",
        // A subsystem, not a command: nothing given is run by a shell.
        "-s",
    ]
    .iter()
    .map(|word| (*word).to_owned())
    .collect();
    words.extend(login);
    words.push("sftp".to_owned());
    words
}

/// Pure: why ssh couldn't start SFTP, from what it said; `None` when it
/// said nothing that helps.
fn ssh_failed(said: &str, locked: bool) -> Option<String> {
    use crate::ssh::SshAccess;
    let said: Vec<&str> = said.lines().filter(|line| !line.starts_with("Warning: Permanently added")).collect();
    let said = said.join("\n");
    if said.contains("subsystem request failed") {
        return Some("La machine n'accepte pas SFTP : la ligne « Subsystem sftp » manque dans /etc/ssh/sshd_config.".to_owned());
    }
    Some(match crate::ssh::access(false, &said) {
        SshAccess::AsksPassword | SshAccess::KeyRefused if locked => {
            "La clé SSH est verrouillée : déverrouille-la depuis la page de la machine (Accès SSH).".to_owned()
        }
        SshAccess::AsksPassword | SshAccess::KeyRefused | SshAccess::KeyLocked => {
            "Il faut un accès SSH par clé : installe la clé depuis la page de la machine (Accès SSH).".to_owned()
        }
        SshAccess::HostKeyChanged => "La clé SSH de la machine a changé.".to_owned(),
        SshAccess::Unreachable(said) if said != "ssh failed" => said,
        _ => return None,
    })
}

/// Log into the host as its terminals do, and start SFTP there.
fn connect(host: &RemoteHost, user: Option<&str>) -> Done<Session> {
    let settings = crate::settings::load().map_err(|err| Fail::Lost(err.to_string()))?;
    crate::ssh_agent::lock_expired();
    let login = crate::ssh::login_words(host, user, &settings).map_err(|err| Fail::Lost(err.to_string()))?;
    let mut command = Command::new("ssh");
    command
        .args(sftp_words(login))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = crate::ssh::hidden(&mut command)
        .spawn()
        .map_err(|err| Fail::Lost(format!("ssh : {err}. OpenSSH est-il installé ?")))?;
    // What ssh says: kept for errors, and Tailscale SSH's check passed on.
    let said = Arc::new(Mutex::new(String::new()));
    let asked = Arc::new(AtomicBool::new(false));
    let listener = child.stderr.take().map(|stderr| {
        let (said, asked, host) = (said.clone(), asked.clone(), host.clone());
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                if let Some(url) = crate::ssh::check_url(&line) {
                    asked.store(true, Ordering::Relaxed);
                    crate::ssh::events::check(&host, &url);
                }
                let mut said = lock(&said);
                if said.len() < 4000 {
                    said.push_str(&line);
                    said.push('\n');
                }
            }
        })
    });
    let mut ssh = Reaped(child);
    let (Some(stdin), Some(stdout)) = (ssh.0.stdin.take(), ssh.0.stdout.take()) else {
        return Err(closed());
    };
    let started = Sftp::start(BufReader::with_capacity(1 << 16, stdout), stdin);
    if asked.load(Ordering::Relaxed) {
        crate::ssh::events::check_done(host);
    }
    match started {
        Ok(sftp) => Ok(Session { sftp, _ssh: ssh }),
        Err(Fail::Lost(why)) => {
            // ssh stopped, and says why; or something else answered.
            let waited = Instant::now();
            let ended = loop {
                match ssh.0.try_wait() {
                    Ok(Some(_)) => break true,
                    Ok(None) if waited.elapsed() < Duration::from_secs(3) => std::thread::sleep(Duration::from_millis(50)),
                    _ => break false,
                }
            };
            if ended {
                // Its last words.
                while listener.as_ref().is_some_and(|thread| !thread.is_finished()) && waited.elapsed() < Duration::from_secs(4) {
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
            let said = lock(&said).clone();
            let locked = crate::ssh::key_locked(host, &settings);
            Err(Fail::Lost(if ended { ssh_failed(&said, locked).unwrap_or(why) } else { why }))
        }
        Err(fail) => Err(fail),
    }
}

/// How long an unused connection stays open.
const IDLE: Duration = Duration::from_secs(5 * 60);

struct Kept {
    session: Arc<Mutex<Session>>,
    used: Instant,
}

/// The open connections, by host and user.
fn kept() -> MutexGuard<'static, HashMap<String, Kept>> {
    static KEPT: OnceLock<Mutex<HashMap<String, Kept>>> = OnceLock::new();
    lock(KEPT.get_or_init(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(60));
            close_idle();
        });
        Mutex::default()
    }))
}

/// Close the connections nobody used for a while.
fn close_idle() {
    let idle: Vec<Kept> = {
        let mut kept = kept();
        let keys: Vec<String> = kept
            .iter()
            .filter(|(_, one)| one.used.elapsed() > IDLE && Arc::strong_count(&one.session) == 1)
            .map(|(key, _)| key.clone())
            .collect();
        keys.iter().filter_map(|key| kept.remove(key)).collect()
    };
    // Closed (ssh waited for) outside the lock.
    drop(idle);
}

/// `work` on the host's open connection, opened if need be. One that broke
/// while unused (sleep, a new network) is opened again, once.
fn with_session<T>(host: &RemoteHost, user: Option<&str>, work: impl Fn(&mut dyn Fs) -> Done<T>) -> Done<T> {
    let key = format!("{}\n{}", host.id, user.unwrap_or_default());
    let mut tries = 0;
    loop {
        tries += 1;
        let reused = kept().get_mut(&key).map(|one| {
            one.used = Instant::now();
            one.session.clone()
        });
        let fresh = reused.is_none();
        let session = match reused {
            Some(session) => session,
            None => {
                let session = Arc::new(Mutex::new(connect(host, user)?));
                let used = Instant::now();
                let replaced = kept().insert(key.clone(), Kept { session: session.clone(), used });
                drop(replaced);
                session
            }
        };
        let done = work(&mut lock(&session).sftp);
        if let Some(one) = kept().get_mut(&key) {
            one.used = Instant::now();
        }
        match done {
            Err(Fail::Lost(why)) => {
                // Broken: forgotten, and closed once nobody uses it.
                let forgotten = {
                    let mut kept = kept();
                    let same = kept.get(&key).is_some_and(|one| Arc::ptr_eq(&one.session, &session));
                    if same { kept.remove(&key) } else { None }
                };
                drop(forgotten);
                if fresh || tries > 1 {
                    return Err(Fail::Lost(why));
                }
            }
            done => return done,
        }
    }
}

// ---- WSL ----

/// A WSL machine's files, through `wsl.exe` as its user; or, without a
/// distribution, the same commands run right here (Linux: the tests).
#[derive(Clone)]
struct Wsl {
    distro: Option<String>,
    user: Option<String>,
}

// The scripts below are one line each: `wsl.exe` gets them through a
// Windows command line.

/// What `find -printf` prints of an entry: its type, its target's, size,
/// time, mode, name, then a NUL.
const FOUND: &str = "%y %Y %s %T@ %m %f\\0";

/// Lists the folder "$1" ("$2" is [`FOUND`]): its resolved path, then its
/// entries, each ended by a NUL.
const LIST: &str = concat!(
    r#"[ -e "$1" ] || { echo 'No such file' >&2; exit 2; }; "#,
    r#"[ -d "$1" ] || { echo 'Not a directory' >&2; exit 2; }; "#,
    r#"cd -P "$1" 2>/dev/null || { echo 'Permission denied' >&2; exit 2; }; "#,
    r#"printf '%s\0' "$PWD"; exec find . -mindepth 1 -maxdepth 1 -printf "$2""#,
);

// No argument is ever empty (`-` says "none"): one that a Windows command
// line lost would shift the next into its place.

/// Renames "$1" to "$2"; over what is there only when "$3" is `replace`
/// (else `keep`).
const MOVE: &str = concat!(
    r#"if [ "$3" != replace ] && { [ -e "$2" ] || [ -L "$2" ]; }; then echo 'File exists' >&2; exit 1; fi; "#,
    r#"exec mv -f -T -- "$1" "$2""#,
);

/// Writes stdin to "$1", then its mode "$2" and time "$3" unless `-`. The
/// time doesn't make the file again (`-c`) if it was removed meanwhile (a
/// cancelled transfer).
const SAVE: &str = concat!(
    r#"cat > "$1" || exit 1; "#,
    r#"if [ "$2" != - ]; then chmod "$2" "$1" || exit 1; fi; "#,
    r#"if [ "$3" != - ]; then touch -c -m -d "@$3" "$1" || true; fi"#,
);

/// Pure: what [`SAVE`] takes after the path: the mode and the time, or `-`.
fn save_args(mode: Option<u32>, modified: Option<i64>) -> [String; 2] {
    [
        mode.map_or_else(|| "-".to_owned(), |mode| format!("{:o}", mode & 0o7777)),
        modified.map_or_else(|| "-".to_owned(), |time| time.to_string()),
    ]
}

const HOME: &str = "cd && pwd -P";

/// Pure: the words after `wsl.exe -d <distro> [-u <user>] --exec`: no
/// shell, or a constant `script` that reads `args` as "$1", "$2"…, in the
/// C locale (messages in English, for [`wsl_failed`]).
fn wsl_words<'a>(script: Option<&'a str>, args: &[&'a str]) -> Vec<&'a str> {
    let mut words = vec!["env", "LC_ALL=C"];
    if let Some(script) = script {
        words.extend(["sh", "-c", script, "sh"]);
    }
    words.extend(args);
    words
}

/// `wsl.exe` speaks UTF-16 when not told otherwise; Linux, UTF-8.
fn decode(bytes: &[u8]) -> String {
    let bytes = bytes.strip_prefix(&[0xff, 0xfe]).unwrap_or(bytes);
    let utf16 = bytes.len() >= 2 && bytes.iter().skip(1).step_by(2).take(16).all(|b| *b == 0);
    if utf16 {
        let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// Pure: what a command in WSL said when it failed.
fn wsl_failed(stderr: &[u8], path: &str) -> Fail {
    let said = decode(stderr);
    let why = if said.contains("No such file") {
        Why::NotFound
    } else if said.contains("Permission denied") || said.contains("Operation not permitted") {
        Why::Permission
    } else if said.contains("File exists") {
        Why::Exists
    } else if said.contains("Not a directory") {
        Why::NotDir
    } else {
        Why::Other
    };
    let said = said.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or_default().to_owned();
    Fail::Said { why, path: path.to_owned(), said }
}

/// Pure: an entry from one [`FOUND`] record.
fn found(record: &str) -> Option<Entry> {
    let mut fields = record.splitn(6, ' ');
    let own = fields.next()?;
    let target = fields.next()?;
    let size = fields.next()?.parse().ok()?;
    let modified = fields.next()?.split('.').next()?.parse().ok();
    let mode = u32::from_str_radix(fields.next()?, 8).ok();
    let name = fields.next()?.to_owned();
    let link = own == "l";
    let kind = match if link { target } else { own } {
        "d" => Kind::Dir,
        "f" => Kind::File,
        _ => Kind::Other,
    };
    Some(Entry { name, kind, link, size, modified, mode })
}

/// Pure: what [`LIST`] printed: the folder's resolved path, then its entries.
fn parse_listing(out: &[u8]) -> Option<(String, Vec<Entry>)> {
    let text = String::from_utf8_lossy(out);
    let mut records = text.split('\0');
    let path = records.next().filter(|path| path.starts_with('/'))?.to_owned();
    Some((path, records.filter_map(found).filter(|entry| name_ok(&entry.name)).collect()))
}

impl Wsl {
    fn command(&self, script: Option<&str>, args: &[&str]) -> Done<Command> {
        let words = wsl_words(script, args);
        let Some(distro) = &self.distro else {
            let mut command = Command::new(words[0]);
            command.args(&words[1..]);
            return Ok(command);
        };
        crate::wsl::command(distro, self.user.as_deref(), &words).map_err(|err| Fail::Lost(err.to_string()))
    }

    /// What it printed, or why it failed (about `path`).
    fn run(&self, script: Option<&str>, args: &[&str], path: &str) -> Done<Vec<u8>> {
        let output = self
            .command(script, args)?
            .stdin(Stdio::null())
            .output()
            .map_err(|err| Fail::Lost(format!("wsl.exe : {err}")))?;
        if output.status.success() {
            return Ok(output.stdout);
        }
        Err(wsl_failed(&output.stderr, path))
    }

    fn spawn(&self, script: Option<&str>, args: &[&str], stdin: Stdio, stdout: Stdio) -> Done<Reaped> {
        let child = self
            .command(script, args)?
            .stdin(stdin)
            .stdout(stdout)
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| Fail::Lost(format!("wsl.exe : {err}")))?;
        Ok(Reaped(child))
    }

    /// Waits for it: done, or why not (about `path`).
    fn finish(child: &mut Reaped, path: &str) -> Done<()> {
        let mut said = Vec::new();
        if let Some(mut stderr) = child.0.stderr.take() {
            let _ = stderr.read_to_end(&mut said);
        }
        match child.0.wait() {
            Ok(status) if status.success() => Ok(()),
            Ok(_) => Err(wsl_failed(&said, path)),
            Err(err) => Err(Fail::Lost(format!("wsl.exe : {err}"))),
        }
    }
}

impl Fs for Wsl {
    fn home(&mut self) -> Done<String> {
        // Asked once per distribution and user: one wsl.exe less per folder.
        static HOMES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
        let homes = HOMES.get_or_init(Default::default);
        let key = format!("{}\n{}", self.distro.as_deref().unwrap_or_default(), self.user.as_deref().unwrap_or_default());
        if let Some(home) = lock(homes).get(&key) {
            return Ok(home.clone());
        }
        let out = self.run(Some(HOME), &[], "~")?;
        let home = String::from_utf8_lossy(&out).trim_end_matches(['\n', '\r']).to_owned();
        let home = if path_ok(&home) { home } else { "/".to_owned() };
        lock(homes).insert(key, home.clone());
        Ok(home)
    }

    fn list(&mut self, dir: &str) -> Done<(String, Vec<Entry>)> {
        let out = self.run(Some(LIST), &[dir, FOUND], dir)?;
        parse_listing(&out).ok_or_else(|| Fail::Lost("Réponse de WSL illisible.".to_owned()))
    }

    fn lstat(&mut self, path: &str) -> Done<Option<Entry>> {
        match self.run(None, &["find", path, "-maxdepth", "0", "-printf", FOUND], path) {
            Ok(out) => Ok(String::from_utf8_lossy(&out).split('\0').find_map(found)),
            Err(Fail::Said { why: Why::NotFound, .. }) => Ok(None),
            Err(fail) => Err(fail),
        }
    }

    fn mkdir(&mut self, path: &str) -> Done<()> {
        self.run(None, &["mkdir", "--", path], path).map(drop)
    }

    fn rename(&mut self, from: &str, to: &str, replace: bool) -> Done<()> {
        match self.run(Some(MOVE), &[from, to, if replace { "replace" } else { "keep" }], from) {
            Err(Fail::Said { why: Why::Exists, .. }) => Err(exists(to)),
            done => done.map(drop),
        }
    }

    fn remove_tree(&mut self, path: &str) -> Done<()> {
        if self.lstat(path)?.is_none() {
            return Err(not_found(path));
        }
        self.run(None, &["rm", "-rf", "--", path], path).map(drop)
    }

    fn read(&mut self, path: &str, to: &mut dyn Write, step: &mut dyn FnMut(u64) -> bool) -> Done<u64> {
        let mut child = self.spawn(None, &["cat", "--", path], Stdio::null(), Stdio::piped())?;
        let mut stdout = child.0.stdout.take().ok_or_else(closed)?;
        let mut buffer = vec![0u8; 1 << 16];
        let mut total = 0u64;
        loop {
            let n = match stdout.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => n,
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => return Err(Fail::Lost("La lecture dans WSL s'est arrêtée.".to_owned())),
            };
            to.write_all(&buffer[..n]).map_err(local_err)?;
            total += n as u64;
            if !step(n as u64) {
                return Err(Fail::Cancelled);
            }
        }
        Wsl::finish(&mut child, path)?;
        Ok(total)
    }

    fn write(
        &mut self,
        from: &mut dyn Read,
        path: &str,
        mode: Option<u32>,
        modified: Option<i64>,
        step: &mut dyn FnMut(u64) -> bool,
    ) -> Done<u64> {
        let [mode, modified] = save_args(mode, modified);
        let mut child = self.spawn(Some(SAVE), &[path, mode.as_str(), modified.as_str()], Stdio::piped(), Stdio::null())?;
        let mut stdin = child.0.stdin.take().ok_or_else(closed)?;
        let mut buffer = vec![0u8; 1 << 16];
        let mut total = 0u64;
        loop {
            let n = fill(from, &mut buffer).map_err(local_err)?;
            if n == 0 {
                break;
            }
            // Refused there (cat stopped): why comes from its end.
            if stdin.write_all(&buffer[..n]).is_err() {
                break;
            }
            total += n as u64;
            if !step(n as u64) {
                return Err(Fail::Cancelled);
            }
        }
        drop(stdin);
        Wsl::finish(&mut child, path)?;
        Ok(total)
    }
}

// ---- This computer ----

/// This computer's files, when it is a machine of the app: read and written
/// by the app itself, as this user. No command, so the same on Linux and on
/// macOS (whose `find`, `mv` and `touch` aren't GNU's).
#[derive(Clone, Copy)]
struct Here;

/// What an error here about `path` is, for the explorer.
fn here_failed(err: std::io::Error, path: &str) -> Fail {
    use std::io::ErrorKind;
    let why = match err.kind() {
        ErrorKind::NotFound => Why::NotFound,
        ErrorKind::PermissionDenied => Why::Permission,
        ErrorKind::AlreadyExists => Why::Exists,
        ErrorKind::NotADirectory => Why::NotDir,
        _ => Why::Other,
    };
    let said = if why == Why::Other { err.to_string() } else { String::new() };
    Fail::Said { why, path: path.to_owned(), said }
}

/// Pure: what metadata says of an entry named `name`: `own` the entry's
/// (a link itself), `target` what a link leads to (`None`: nowhere).
fn here_entry(name: String, own: &std::fs::Metadata, target: Option<&std::fs::Metadata>) -> Entry {
    let link = own.file_type().is_symlink();
    let shown = if link { target } else { Some(own) };
    let kind = match shown {
        Some(meta) if meta.is_dir() => Kind::Dir,
        Some(meta) if meta.is_file() => Kind::File,
        _ => Kind::Other,
    };
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        Some(own.permissions().mode() & 0o7777)
    };
    #[cfg(not(unix))]
    let mode = None;
    Entry {
        name,
        kind,
        link,
        size: shown.map_or(own.len(), std::fs::Metadata::len),
        modified: own.modified().ok().and_then(unix_seconds),
        mode,
    }
}

impl Here {
    fn entry(path: &Path, name: String) -> std::io::Result<Entry> {
        let own = std::fs::symlink_metadata(path)?;
        let target = if own.file_type().is_symlink() { std::fs::metadata(path).ok() } else { None };
        Ok(here_entry(name, &own, target.as_ref()))
    }
}

impl Fs for Here {
    fn home(&mut self) -> Done<String> {
        let home = std::env::var_os("HOME").map(PathBuf::from).filter(|home| home.is_absolute());
        let home = home.and_then(|home| std::fs::canonicalize(home).ok());
        let home = home.and_then(|home| home.to_str().map(str::to_owned)).filter(|home| path_ok(home));
        Ok(home.unwrap_or_else(|| "/".to_owned()))
    }

    fn list(&mut self, dir: &str) -> Done<(String, Vec<Entry>)> {
        let resolved = std::fs::canonicalize(dir).map_err(|err| here_failed(err, dir))?;
        let path = resolved.to_str().map(str::to_owned).ok_or_else(|| Fail::Invalid(format!("« {dir} » : un nom illisible")))?;
        if !resolved.is_dir() {
            return Err(Fail::Said { why: Why::NotDir, path, said: String::new() });
        }
        let mut entries = Vec::new();
        for item in std::fs::read_dir(&resolved).map_err(|err| here_failed(err, &path))? {
            let item = item.map_err(|err| here_failed(err, &path))?;
            // A name that isn't UTF-8 can't be shown nor sent back.
            let Ok(name) = item.file_name().into_string() else { continue };
            if !name_ok(&name) {
                continue;
            }
            // Gone meanwhile, or unreadable: not listed, as `find` does.
            if let Ok(entry) = Here::entry(&item.path(), name) {
                entries.push(entry);
            }
        }
        Ok((path, entries))
    }

    fn lstat(&mut self, path: &str) -> Done<Option<Entry>> {
        match Here::entry(Path::new(path), base_name(path).to_owned()) {
            Ok(entry) => Ok(Some(entry)),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(here_failed(err, path)),
        }
    }

    fn mkdir(&mut self, path: &str) -> Done<()> {
        std::fs::create_dir(path).map_err(|err| here_failed(err, path))
    }

    fn rename(&mut self, from: &str, to: &str, replace: bool) -> Done<()> {
        if !replace && std::fs::symlink_metadata(to).is_ok() {
            return Err(exists(to));
        }
        std::fs::rename(from, to).map_err(|err| here_failed(err, from))
    }

    fn remove_tree(&mut self, path: &str) -> Done<()> {
        let own = std::fs::symlink_metadata(path).map_err(|err| here_failed(err, path))?;
        // A link is removed, never what it leads to.
        let removed = if own.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) };
        removed.map_err(|err| here_failed(err, path))
    }

    fn read(&mut self, path: &str, to: &mut dyn Write, step: &mut dyn FnMut(u64) -> bool) -> Done<u64> {
        let mut file = File::open(path).map_err(|err| here_failed(err, path))?;
        let mut buffer = vec![0u8; 1 << 16];
        let mut total = 0u64;
        loop {
            let n = match file.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => n,
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(here_failed(err, path)),
            };
            to.write_all(&buffer[..n]).map_err(local_err)?;
            total += n as u64;
            if !step(n as u64) {
                return Err(Fail::Cancelled);
            }
        }
        Ok(total)
    }

    fn write(
        &mut self,
        from: &mut dyn Read,
        path: &str,
        mode: Option<u32>,
        modified: Option<i64>,
        step: &mut dyn FnMut(u64) -> bool,
    ) -> Done<u64> {
        let mut file = File::create(path).map_err(|err| here_failed(err, path))?;
        let mut buffer = vec![0u8; 1 << 16];
        let mut total = 0u64;
        loop {
            let n = fill(from, &mut buffer).map_err(local_err)?;
            if n == 0 {
                break;
            }
            file.write_all(&buffer[..n]).map_err(|err| here_failed(err, path))?;
            total += n as u64;
            if !step(n as u64) {
                return Err(Fail::Cancelled);
            }
        }
        #[cfg(unix)]
        if let Some(mode) = mode {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(mode & 0o7777)).map_err(|err| here_failed(err, path))?;
        }
        #[cfg(not(unix))]
        let _ = mode;
        // The file's own time, as where it comes from (not essential).
        if let Some(time) = modified.and_then(system_time) {
            let _ = file.set_modified(time);
        }
        Ok(total)
    }
}

// ---- Transfers ----

/// The event a transfer's progress comes as.
const PROGRESS: &str = "files-progress";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent<'a> {
    id: &'a str,
    done: u64,
    total: u64,
    /// The file on its way.
    file: Option<&'a str>,
}

/// A transfer's progress, told to the window a few times a second.
struct Progress {
    app: Option<tauri::AppHandle>,
    id: String,
    done: u64,
    total: u64,
    file: Option<String>,
    told: Option<Instant>,
    cancel: Arc<AtomicBool>,
}

impl Progress {
    fn new(app: Option<tauri::AppHandle>, id: &str, cancel: Arc<AtomicBool>) -> Progress {
        Progress { app, id: id.to_owned(), done: 0, total: 0, file: None, told: None, cancel }
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    /// `n` more bytes moved; false once the transfer is cancelled.
    fn add(&mut self, n: u64) -> bool {
        self.done += n;
        if self.told.is_none_or(|told| told.elapsed() >= Duration::from_millis(150)) {
            self.tell();
        }
        !self.cancelled()
    }

    fn file(&mut self, name: &str) {
        self.file = Some(name.to_owned());
        self.tell();
    }

    fn tell(&mut self) {
        self.told = Some(Instant::now());
        if let Some(app) = &self.app {
            let event = ProgressEvent { id: &self.id, done: self.done, total: self.total, file: self.file.as_deref() };
            let _ = app.emit(PROGRESS, event);
        }
    }
}

/// A step of a download.
enum Fetch {
    Dir(PathBuf),
    File { remote: String, local: PathBuf, size: u64, modified: Option<i64> },
}

/// What fetching `remote` (`entry`) as `local` takes. Inside folders, links
/// are fetched when they lead to a file, left out when they lead to a
/// folder (no loops); a link picked itself is followed.
fn plan_fetch(fs: &mut dyn Fs, remote: &str, entry: &Entry, local: PathBuf, top: bool, plan: &mut Vec<Fetch>) -> Done<()> {
    match entry.kind {
        Kind::Dir if top || !entry.link => {
            plan.push(Fetch::Dir(local.clone()));
            let (_, entries) = fs.list(remote)?;
            for child in entries {
                let name = local_name(&child.name, cfg!(windows));
                plan_fetch(fs, &join(remote, &child.name), &child, local.join(name), false, plan)?;
            }
        }
        Kind::File => plan.push(Fetch::File { remote: remote.to_owned(), local, size: entry.size, modified: entry.modified }),
        // Devices, sockets, links to folders inside a folder.
        _ => {}
    }
    Ok(())
}

/// Fetch `paths`: into the file `local` (one file), or into the folder
/// `local`, each under its name, numbered when taken.
fn download(fs: &mut dyn Fs, paths: &[String], local: &Path, folder: bool, progress: &mut Progress) -> Done<Transferred> {
    let mut plan = Vec::new();
    let mut tops = Vec::new();
    for path in paths {
        let entry = fs.lstat(path)?.ok_or_else(|| not_found(path))?;
        if folder {
            let target = free_local(local, &local_name(&entry.name, cfg!(windows)), &tops);
            tops.push(target.clone());
            plan_fetch(fs, path, &entry, target, true, &mut plan)?;
        } else if entry.kind == Kind::File {
            plan.push(Fetch::File { remote: path.clone(), local: local.to_path_buf(), size: entry.size, modified: entry.modified });
        } else {
            return Err(Fail::Invalid(format!("« {path} » n'est pas un fichier")));
        }
        if progress.cancelled() {
            return Err(Fail::Cancelled);
        }
    }
    progress.total = plan.iter().map(|step| if let Fetch::File { size, .. } = step { *size } else { 0 }).sum();
    let mut done = Transferred::default();
    for step in plan {
        if progress.cancelled() {
            return Err(Fail::Cancelled);
        }
        match step {
            Fetch::Dir(dir) => std::fs::create_dir_all(&dir).map_err(|err| Fail::Local(dir.clone(), err))?,
            Fetch::File { remote, local, modified, .. } => {
                progress.file(base_name(&remote));
                done.bytes += fetch_file(fs, &remote, &local, modified, progress)?;
                done.files += 1;
            }
        }
    }
    Ok(done)
}

/// One file, written beside its place under a temporary name, renamed once
/// complete, with the host's time.
fn fetch_file(fs: &mut dyn Fs, remote: &str, local: &Path, modified: Option<i64>, progress: &mut Progress) -> Done<u64> {
    // Errors name the file asked for, not its temporary name.
    let part = part_path(local);
    let file = File::create(&part).map_err(|err| Fail::Local(local.to_path_buf(), err))?;
    let mut writer = BufWriter::with_capacity(1 << 16, file);
    let fetched = fs.read(remote, &mut writer, &mut |n| progress.add(n)).map_err(|fail| fail.at(local));
    let finished = fetched.and_then(|bytes| {
        let file = writer.into_inner().map_err(|err| Fail::Local(local.to_path_buf(), err.into_error()))?;
        if let Some(time) = modified.and_then(system_time) {
            let _ = file.set_modified(time);
        }
        drop(file);
        std::fs::rename(&part, local).map_err(|err| Fail::Local(local.to_path_buf(), err))?;
        Ok(bytes)
    });
    if finished.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    finished
}

/// A step of an upload.
enum Put {
    Dir(String),
    File { local: PathBuf, remote: String, size: u64, modified: Option<i64> },
}

/// What sending `local` as `remote` takes. Links are followed to files; to
/// folders only when picked themselves (no loops).
fn plan_send(local: &Path, remote: String, top: bool, plan: &mut Vec<Put>) -> Done<()> {
    let mut meta = std::fs::symlink_metadata(local).map_err(|err| Fail::Local(local.to_path_buf(), err))?;
    if meta.file_type().is_symlink() {
        match std::fs::metadata(local) {
            Ok(target) if target.is_file() || top => meta = target,
            _ => return Ok(()),
        }
    }
    if meta.is_dir() {
        plan.push(Put::Dir(remote.clone()));
        let mut names = Vec::new();
        for entry in std::fs::read_dir(local).map_err(|err| Fail::Local(local.to_path_buf(), err))? {
            names.push(entry.map_err(|err| Fail::Local(local.to_path_buf(), err))?.file_name());
        }
        names.sort();
        for name in names {
            let child = local.join(&name);
            let Some(name) = name.to_str().filter(|name| name_ok(name)) else {
                return Err(Fail::Invalid(format!("{} : un nom que la machine ne prend pas", child.display())));
            };
            plan_send(&child, join(&remote, name), false, plan)?;
        }
    } else if meta.is_file() {
        let modified = meta.modified().ok().and_then(unix_seconds);
        plan.push(Put::File { local: local.to_path_buf(), remote, size: meta.len(), modified });
    }
    Ok(())
}

/// Send `locals` into the folder `dir`. Unless `replace`, nothing is sent
/// when one of them is there already (the window asks, then sends again);
/// with it, files are replaced and folders merged.
fn upload(fs: &mut dyn Fs, locals: &[PathBuf], dir: &str, replace: bool, progress: &mut Progress) -> Done<Transferred> {
    let mut plan = Vec::new();
    let mut taken = Vec::new();
    for local in locals {
        let Some(name) = local.file_name().and_then(|name| name.to_str()).filter(|name| name_ok(name)) else {
            return Err(Fail::Invalid(format!("{} : un nom que la machine ne prend pas", local.display())));
        };
        let remote = join(dir, name);
        if !replace && fs.lstat(&remote)?.is_some() {
            taken.push(name.to_owned());
        }
        plan_send(local, remote, true, &mut plan)?;
    }
    if !taken.is_empty() {
        return Err(Fail::Said { why: Why::Exists, path: taken.join(", "), said: String::new() });
    }
    progress.total = plan.iter().map(|step| if let Put::File { size, .. } = step { *size } else { 0 }).sum();
    let mut done = Transferred::default();
    for step in plan {
        if progress.cancelled() {
            return Err(Fail::Cancelled);
        }
        match step {
            Put::Dir(remote) => match fs.lstat(&remote)? {
                Some(entry) if entry.kind == Kind::Dir => {}
                Some(_) => return Err(exists(&remote)),
                None => fs.mkdir(&remote)?,
            },
            Put::File { local, remote, modified, .. } => {
                progress.file(base_name(&remote));
                done.bytes += send_file(fs, &local, &remote, modified, progress)?;
                done.files += 1;
            }
        }
    }
    Ok(done)
}

/// One file, written beside its place under a hidden name, renamed over it
/// once complete, with the mode of the file it replaces.
fn send_file(fs: &mut dyn Fs, local: &Path, remote: &str, modified: Option<i64>, progress: &mut Progress) -> Done<u64> {
    let there = fs.lstat(remote)?;
    if there.as_ref().is_some_and(|entry| entry.kind == Kind::Dir && !entry.link) {
        return Err(exists(remote));
    }
    let mode = there.filter(|entry| entry.kind == Kind::File && !entry.link).and_then(|entry| entry.mode);
    let part = join(&parent(remote), &part_name(base_name(remote)));
    let file = File::open(local).map_err(|err| Fail::Local(local.to_path_buf(), err))?;
    let mut reader = BufReader::with_capacity(1 << 16, file);
    let sent = fs
        .write(&mut reader, &part, mode, modified, &mut |n| progress.add(n))
        .map_err(|fail| fail.at(local))
        .and_then(|bytes| fs.rename(&part, remote, true).map(|()| bytes));
    if sent.is_err() {
        let _ = fs.remove_tree(&part);
    }
    // Errors name the file sent, not its temporary name.
    sent.map_err(|fail| match fail {
        Fail::Said { why, path, said } if path == part => Fail::Said { why, path: remote.to_owned(), said },
        other => other,
    })
}

/// Pure: a transfer's id, from the window: short, plain.
fn transfer_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// The transfers under way, by id: whether each was cancelled.
fn transfers() -> MutexGuard<'static, HashMap<String, Arc<AtomicBool>>> {
    static TRANSFERS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    lock(TRANSFERS.get_or_init(Default::default))
}

/// A transfer under way, forgotten when it ends.
struct Registered {
    id: String,
    cancel: Arc<AtomicBool>,
}

impl Registered {
    fn new(id: &str) -> AppResult<Registered> {
        if !transfer_id_ok(id) {
            return Err(AppError::Validation(format!("{id:?} isn't a transfer id")));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        transfers().insert(id.to_owned(), cancel.clone());
        Ok(Registered { id: id.to_owned(), cancel })
    }
}

impl Drop for Registered {
    fn drop(&mut self) {
        transfers().remove(&self.id);
    }
}

// ---- The commands ----

/// Where a host's files are reached.
enum Place {
    Ssh(RemoteHost, Option<String>),
    Wsl(Wsl),
    Here,
}

impl Place {
    /// `work` on the host's open connection.
    fn shared<T>(&self, work: impl Fn(&mut dyn Fs) -> Done<T>) -> Done<T> {
        match self {
            Place::Ssh(host, user) => with_session(host, user.as_deref(), work),
            Place::Wsl(wsl) => work(&mut wsl.clone()),
            Place::Here => work(&mut Here),
        }
    }

    /// `work` on a connection of its own: a transfer.
    fn own<T>(&self, work: impl FnOnce(&mut dyn Fs) -> Done<T>) -> Done<T> {
        match self {
            Place::Ssh(host, user) => {
                let mut session = connect(host, user.as_deref())?;
                work(&mut session.sftp)
            }
            Place::Wsl(wsl) => work(&mut wsl.clone()),
            Place::Here => work(&mut Here),
        }
    }
}

/// Who the host's files are read as: its SSH user, else the owner of its
/// server's home folder (as for its terminals), asked once.
async fn user_for(list: &HostList, host: &RemoteHost) -> Option<String> {
    if host.ssh_user.is_some() {
        return host.ssh_user.clone();
    }
    static KNOWN: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    let known = KNOWN.get_or_init(Default::default);
    let cached = lock(known).get(&host.id).cloned();
    if cached.is_some() {
        return cached;
    }
    let info = remote::info(list, secrets::store(), &host.id).await.ok()?;
    let user = remote::user_from_home(&info.home)?;
    lock(known).insert(host.id.clone(), user.clone());
    Some(user)
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

async fn place(host_id: &str) -> AppResult<Place> {
    let list = HostList::default_list()?;
    let host = list.find(host_id)?;
    if host.local {
        return Ok(Place::Here);
    }
    let user = user_for(&list, &host).await;
    let Some(distro) = host.wsl_distro.clone() else {
        return Ok(Place::Ssh(host, user));
    };
    // Its files don't start a stopped distribution: that's the user's call.
    let asked = distro.clone();
    if !blocking(move || Ok(crate::wsl::running(&asked))).await? {
        return Err(AppError::Remote { code: "wsl_stopped".into(), message: format!("{distro} (WSL) est arrêtée.") });
    }
    Ok(Place::Wsl(Wsl { distro: Some(distro), user }))
}

fn checked(path: &str) -> AppResult<String> {
    plain(path).map_err(Fail::into_error)
}

fn checked_name(name: &str) -> AppResult<&str> {
    if name_ok(name) {
        Ok(name)
    } else {
        Err(AppError::Validation(format!("« {name} » : un nom, sans /")))
    }
}

/// A folder of the host: `None` for the home folder (`~` works too).
#[tauri::command]
pub async fn files_list(host_id: String, path: Option<String>) -> AppResult<Listing> {
    let place = place(&host_id).await?;
    blocking(move || {
        place
            .shared(|fs| {
                let home = fs.home()?;
                let wanted = match path.as_deref() {
                    None | Some("") => home.clone(),
                    Some(path) => expand(path, &home)?,
                };
                let (path, entries) = fs.list(&wanted)?;
                Ok(Listing { path, home, entries })
            })
            .map_err(Fail::into_error)
    })
    .await
}

/// A new folder `name` in `dir`: its path.
#[tauri::command]
pub async fn files_mkdir(host_id: String, dir: String, name: String) -> AppResult<String> {
    let path = join(&checked(&dir)?, checked_name(&name)?);
    let place = place(&host_id).await?;
    blocking(move || {
        place.shared(|fs| fs.mkdir(&path)).map_err(Fail::into_error)?;
        Ok(path)
    })
    .await
}

/// `path` renamed `name`, in the same folder: its new path. Nothing is
/// replaced.
#[tauri::command]
pub async fn files_rename(host_id: String, path: String, name: String) -> AppResult<String> {
    let from = checked(&path)?;
    let to = join(&parent(&from), checked_name(&name)?);
    let place = place(&host_id).await?;
    if from == "/" {
        return Err(AppError::Validation("Pas la racine.".into()));
    }
    blocking(move || {
        if from != to {
            place.shared(|fs| fs.rename(&from, &to, false)).map_err(Fail::into_error)?;
        }
        Ok(to)
    })
    .await
}

/// Deletes `paths`, folders with all they hold (the window asked first).
#[tauri::command]
pub async fn files_delete(host_id: String, paths: Vec<String>) -> AppResult<()> {
    for path in &paths {
        if checked(path)? == "/" {
            return Err(AppError::Validation("Pas la racine.".into()));
        }
    }
    let place = place(&host_id).await?;
    blocking(move || {
        place
            .shared(|fs| {
                paths.iter().try_for_each(|path| match fs.remove_tree(path) {
                    // Gone already (or by a first try that lost its answer).
                    Err(Fail::Said { why: Why::NotFound, .. }) => Ok(()),
                    done => done,
                })
            })
            .map_err(Fail::into_error)
    })
    .await
}

/// Fetches `paths` to this computer: as the file `local` (one file), or
/// into the folder `local` (`folder`), each under its name, numbered when
/// taken. Progress comes as `files-progress` events with `id`.
#[tauri::command]
pub async fn files_download(
    app: tauri::AppHandle,
    host_id: String,
    id: String,
    paths: Vec<String>,
    local: String,
    folder: bool,
) -> AppResult<Transferred> {
    let local = PathBuf::from(local);
    if !local.is_absolute() {
        return Err(AppError::Validation(format!("{} : un chemin complet", local.display())));
    }
    if paths.is_empty() || (!folder && paths.len() != 1) {
        return Err(AppError::Validation("un fichier, ou des éléments vers un dossier".into()));
    }
    for path in &paths {
        checked(path)?;
    }
    let registered = Registered::new(&id)?;
    let place = place(&host_id).await?;
    blocking(move || {
        let mut progress = Progress::new(Some(app), &registered.id, registered.cancel.clone());
        let done = place.own(|fs| download(fs, &paths, &local, folder, &mut progress));
        progress.tell();
        done.map_err(Fail::into_error)
    })
    .await
}

/// Sends files and folders of this computer (`locals`) into the folder
/// `dir`. Unless `replace`, fails with `exists` before sending anything
/// when one is there already. Progress comes as `files-progress` events.
#[tauri::command]
pub async fn files_upload(
    app: tauri::AppHandle,
    host_id: String,
    id: String,
    locals: Vec<String>,
    dir: String,
    replace: bool,
) -> AppResult<Transferred> {
    let dir = checked(&dir)?;
    let locals: Vec<PathBuf> = locals.into_iter().map(PathBuf::from).collect();
    if locals.is_empty() || locals.iter().any(|local| !local.is_absolute()) {
        return Err(AppError::Validation("des chemins complets de ce PC".into()));
    }
    let registered = Registered::new(&id)?;
    let place = place(&host_id).await?;
    blocking(move || {
        let mut progress = Progress::new(Some(app), &registered.id, registered.cancel.clone());
        let done = place.own(|fs| upload(fs, &locals, &dir, replace, &mut progress));
        progress.tell();
        done.map_err(Fail::into_error)
    })
    .await
}

/// Stops a transfer: it ends with `cancelled`, leaving nothing half written.
#[tauri::command]
pub fn files_cancel(id: String) {
    if let Some(cancel) = transfers().get(&id) {
        cancel.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An SFTP server on a folder, in a thread: what OpenSSH's sftp-server
    /// answers, with reads cut short (10000 bytes at most) and folders read
    /// two entries at a time, so the client's paths for both are taken.
    mod fake {
        use std::io::{Seek, SeekFrom};

        use super::super::*;

        const FX_FAILURE: u32 = 4;
        const FX_OP_UNSUPPORTED: u32 = 8;

        enum Open {
            File(File),
            Dir(Vec<(String, Attrs)>),
        }

        pub fn serve(root: PathBuf, mut input: impl Read, mut output: impl Write) {
            let mut handles: HashMap<Vec<u8>, Open> = HashMap::new();
            let mut next = 0u32;
            loop {
                let mut length = [0u8; 4];
                if input.read_exact(&mut length).is_err() {
                    return;
                }
                let mut body = vec![0u8; u32::from_be_bytes(length) as usize];
                if input.read_exact(&mut body).is_err() {
                    return;
                }
                let reply = if body[0] == INIT {
                    Packet::new(VERSION).u32(3).str("posix-rename@openssh.com").str("1")
                } else {
                    let mut fields = Fields(&body[1..]);
                    let id = fields.u32().unwrap();
                    answer(&root, &mut handles, &mut next, body[0], id, &mut fields)
                };
                if output.write_all(&reply.done()).and_then(|()| output.flush()).is_err() {
                    return;
                }
            }
        }

        fn local(root: &Path, path: &str) -> PathBuf {
            let mut local = root.to_path_buf();
            local.extend(normalize(path).split('/').filter(|part| !part.is_empty()));
            local
        }

        fn status(id: u32, code: u32) -> Packet {
            Packet::new(STATUS).u32(id).u32(code).str("message").str("")
        }

        fn done(id: u32, result: std::io::Result<()>) -> Packet {
            match result {
                Ok(()) => status(id, FX_OK),
                Err(err) => status(
                    id,
                    match err.kind() {
                        std::io::ErrorKind::NotFound => FX_NO_SUCH_FILE,
                        std::io::ErrorKind::PermissionDenied => FX_PERMISSION_DENIED,
                        _ => FX_FAILURE,
                    },
                ),
            }
        }

        fn attrs(meta: &std::fs::Metadata) -> Attrs {
            let perms = if meta.file_type().is_symlink() {
                0o120_777
            } else if meta.is_dir() {
                0o040_755
            } else {
                0o100_644
            };
            let mtime = meta.modified().ok().and_then(unix_seconds).map(|time| time as u32);
            Attrs { size: Some(meta.len()), perms: Some(perms), mtime }
        }

        fn handle(handles: &mut HashMap<Vec<u8>, Open>, next: &mut u32, id: u32, open: Open) -> Packet {
            *next += 1;
            let handle = next.to_string().into_bytes();
            handles.insert(handle.clone(), open);
            Packet::new(HANDLE).u32(id).bytes(&handle)
        }

        fn answer(root: &Path, handles: &mut HashMap<Vec<u8>, Open>, next: &mut u32, kind: u8, id: u32, fields: &mut Fields) -> Packet {
            match kind {
                REALPATH => {
                    let path = fields.string().unwrap();
                    let path = if path == "." { "/home/alex".to_owned() } else { normalize(&path) };
                    if !local(root, &path).exists() {
                        return status(id, FX_NO_SUCH_FILE);
                    }
                    Packet::new(NAME).u32(id).u32(1).str(&path).str(&path).attrs(&Attrs::default())
                }
                STAT | LSTAT => {
                    let path = local(root, &fields.string().unwrap());
                    let meta = if kind == STAT { std::fs::metadata(path) } else { std::fs::symlink_metadata(path) };
                    match meta {
                        Ok(meta) => Packet::new(ATTRS).u32(id).attrs(&attrs(&meta)),
                        Err(err) => done(id, Err(err)),
                    }
                }
                OPENDIR => match std::fs::read_dir(local(root, &fields.string().unwrap())) {
                    Ok(read) => {
                        let mut entries = vec![(".".to_owned(), Attrs::default()), ("..".to_owned(), Attrs::default())];
                        for entry in read.map(Result::unwrap) {
                            let meta = std::fs::symlink_metadata(entry.path()).unwrap();
                            entries.push((entry.file_name().into_string().unwrap(), attrs(&meta)));
                        }
                        handle(handles, next, id, Open::Dir(entries))
                    }
                    Err(err) => done(id, Err(err)),
                },
                READDIR => match handles.get_mut(fields.bytes().unwrap()) {
                    Some(Open::Dir(entries)) if !entries.is_empty() => {
                        let batch: Vec<_> = entries.drain(..entries.len().min(2)).collect();
                        let mut packet = Packet::new(NAME).u32(id).u32(batch.len() as u32);
                        for (name, attrs) in batch {
                            packet = packet.str(&name).str(&name).attrs(&attrs);
                        }
                        packet
                    }
                    Some(Open::Dir(_)) => status(id, FX_EOF),
                    _ => status(id, FX_FAILURE),
                },
                OPEN => {
                    let path = local(root, &fields.string().unwrap());
                    let flags = fields.u32().unwrap();
                    fields.attrs().unwrap();
                    let file = if flags & OPEN_WRITE != 0 { File::create(path) } else { File::open(path) };
                    match file {
                        Ok(file) => handle(handles, next, id, Open::File(file)),
                        Err(err) => done(id, Err(err)),
                    }
                }
                READ => {
                    let Some(Open::File(file)) = handles.get_mut(fields.bytes().unwrap()) else { return status(id, FX_FAILURE) };
                    let offset = fields.u64().unwrap();
                    let length = fields.u32().unwrap().min(10_000) as usize;
                    file.seek(SeekFrom::Start(offset)).unwrap();
                    let mut buffer = vec![0u8; length];
                    let n = file.read(&mut buffer).unwrap();
                    if n == 0 {
                        return status(id, FX_EOF);
                    }
                    Packet::new(DATA).u32(id).bytes(&buffer[..n])
                }
                WRITE => {
                    let Some(Open::File(file)) = handles.get_mut(fields.bytes().unwrap()) else { return status(id, FX_FAILURE) };
                    let offset = fields.u64().unwrap();
                    let data = fields.bytes().unwrap();
                    done(id, file.seek(SeekFrom::Start(offset)).and_then(|_| file.write_all(data)))
                }
                FSETSTAT => status(id, FX_OK),
                CLOSE => {
                    handles.remove(fields.bytes().unwrap());
                    status(id, FX_OK)
                }
                REMOVE => done(id, std::fs::remove_file(local(root, &fields.string().unwrap()))),
                RMDIR => done(id, std::fs::remove_dir(local(root, &fields.string().unwrap()))),
                MKDIR => done(id, std::fs::create_dir(local(root, &fields.string().unwrap()))),
                RENAME => {
                    let (from, to) = (local(root, &fields.string().unwrap()), local(root, &fields.string().unwrap()));
                    if to.exists() {
                        return status(id, FX_FAILURE);
                    }
                    done(id, std::fs::rename(from, to))
                }
                EXTENDED if fields.string().unwrap() == "posix-rename@openssh.com" => {
                    let (from, to) = (local(root, &fields.string().unwrap()), local(root, &fields.string().unwrap()));
                    done(id, std::fs::rename(from, to))
                }
                _ => status(id, FX_OP_UNSUPPORTED),
            }
        }
    }

    type Served = Sftp<std::io::PipeReader, std::io::PipeWriter>;

    /// A home folder `/home/alex` with `projets/` and `notes.md`, served.
    fn served() -> (tempfile::TempDir, PathBuf, Served) {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home").join("alex");
        std::fs::create_dir_all(home.join("projets").join("parser")).unwrap();
        std::fs::write(home.join("notes.md"), "# notes").unwrap();
        std::fs::write(home.join(".bashrc"), "").unwrap();
        std::fs::write(home.join("projets").join("README.md"), "lisez-moi").unwrap();
        let (client_in, server_out) = std::io::pipe().unwrap();
        let (server_in, client_out) = std::io::pipe().unwrap();
        let served = root.path().to_path_buf();
        std::thread::spawn(move || fake::serve(served, server_in, server_out));
        let sftp = Sftp::start(client_in, client_out).unwrap();
        (root, home, sftp)
    }

    fn progress() -> Progress {
        Progress::new(None, "t1", Arc::new(AtomicBool::new(false)))
    }

    fn sorted(mut entries: Vec<Entry>) -> Vec<Entry> {
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        entries
    }

    /// Bytes that don't repeat on a chunk's boundaries.
    fn big(size: usize) -> Vec<u8> {
        (0..size).map(|i| (i * 7 % 251) as u8).collect()
    }

    #[test]
    fn lists_a_folder_as_the_host_resolves_it() {
        let (_root, _home, mut sftp) = served();
        assert!(sftp.posix_rename);
        assert_eq!(sftp.home().unwrap(), "/home/alex");
        let (path, entries) = sftp.list("/home/alex/projets/..").unwrap();
        assert_eq!(path, "/home/alex");
        let entries = sorted(entries);
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, [".bashrc", "notes.md", "projets"]);
        assert_eq!(entries[1].kind, Kind::File);
        assert_eq!(entries[1].size, 7);
        assert_eq!(entries[1].mode, Some(0o644));
        assert!(entries[1].modified.is_some());
        assert_eq!(entries[2].kind, Kind::Dir);
        assert!(matches!(sftp.list("/home/alex/nope"), Err(Fail::Said { why: Why::NotFound, .. })));
        assert!(matches!(sftp.list("/home/alex/notes.md"), Err(Fail::Said { why: Why::NotDir, .. })));
        let notes = sftp.lstat("/home/alex/notes.md").unwrap().unwrap();
        assert_eq!((notes.name.as_str(), notes.kind), ("notes.md", Kind::File));
        assert_eq!(sftp.lstat("/home/alex/nope").unwrap(), None);
    }

    #[test]
    fn streams_files_both_ways() {
        let (_root, home, mut sftp) = served();
        let bytes = big(1_234_567);
        let mut sent = 0;
        let size = sftp
            .write(&mut bytes.as_slice(), "/home/alex/big.bin", None, Some(1_700_000_000), &mut |n| {
                sent += n;
                true
            })
            .unwrap();
        assert_eq!((size, sent), (bytes.len() as u64, bytes.len() as u64));
        assert_eq!(std::fs::read(home.join("big.bin")).unwrap(), bytes);
        // The server answers 10000 bytes at most: the rest is asked again.
        let mut fetched = Vec::new();
        let mut steps = 0;
        let size = sftp
            .read("/home/alex/big.bin", &mut fetched, &mut |_| {
                steps += 1;
                true
            })
            .unwrap();
        assert_eq!(size, bytes.len() as u64);
        assert!(fetched == bytes, "the fetched bytes differ");
        assert!(steps > 100);
        // An empty file.
        let mut empty = Vec::new();
        assert_eq!(sftp.read("/home/alex/.bashrc", &mut empty, &mut |_| true).unwrap(), 0);
        assert!(matches!(
            sftp.read("/home/alex/nope", &mut empty, &mut |_| true),
            Err(Fail::Said { why: Why::NotFound, .. })
        ));
    }

    #[test]
    fn a_cancelled_fetch_leaves_the_connection_usable() {
        let (_root, home, mut sftp) = served();
        std::fs::write(home.join("big.bin"), big(2_000_000)).unwrap();
        let mut steps = 0;
        let fetched = sftp.read("/home/alex/big.bin", &mut Vec::new(), &mut |_| {
            steps += 1;
            steps < 3
        });
        assert!(matches!(fetched, Err(Fail::Cancelled)));
        // The answers on their way were read: the next request gets its own.
        assert_eq!(sftp.list("/home/alex").unwrap().0, "/home/alex");
        let mut sent = 0;
        let written = sftp.write(&mut big(500_000).as_slice(), "/home/alex/up.bin", None, None, &mut |_| {
            sent += 1;
            sent < 2
        });
        assert!(matches!(written, Err(Fail::Cancelled)));
        assert_eq!(sftp.list("/home/alex").unwrap().0, "/home/alex");
    }

    #[test]
    fn makes_renames_and_deletes() {
        let (_root, home, mut sftp) = served();
        sftp.mkdir("/home/alex/neuf").unwrap();
        assert!(home.join("neuf").is_dir());
        assert!(matches!(sftp.mkdir("/home/alex/neuf"), Err(Fail::Said { why: Why::Exists, .. })));
        sftp.rename("/home/alex/notes.md", "/home/alex/notes.txt", false).unwrap();
        assert!(home.join("notes.txt").is_file());
        std::fs::write(home.join("autre.txt"), "autre").unwrap();
        assert!(matches!(
            sftp.rename("/home/alex/autre.txt", "/home/alex/notes.txt", false),
            Err(Fail::Said { why: Why::Exists, .. })
        ));
        sftp.rename("/home/alex/autre.txt", "/home/alex/notes.txt", true).unwrap();
        assert_eq!(std::fs::read_to_string(home.join("notes.txt")).unwrap(), "autre");
        sftp.remove_tree("/home/alex/projets").unwrap();
        assert!(!home.join("projets").exists());
        sftp.remove_tree("/home/alex/notes.txt").unwrap();
        assert!(!home.join("notes.txt").exists());
        assert!(matches!(sftp.remove_tree("/home/alex/nope"), Err(Fail::Said { why: Why::NotFound, .. })));
    }

    #[test]
    fn sends_and_fetches_folders() {
        let (_root, home, mut sftp) = served();
        let here = tempfile::tempdir().unwrap();
        let site = here.path().join("site");
        std::fs::create_dir_all(site.join("css")).unwrap();
        std::fs::write(site.join("index.html"), "<h1>salut</h1>").unwrap();
        std::fs::write(site.join("css").join("style.css"), big(100_000)).unwrap();
        let photo = here.path().join("photo.jpg");
        std::fs::write(&photo, big(70_000)).unwrap();

        let mut progress = progress();
        let sent = upload(&mut sftp, &[site.clone(), photo.clone()], "/home/alex", false, &mut progress).unwrap();
        assert_eq!(sent, Transferred { files: 3, bytes: 170_014 });
        assert_eq!((progress.done, progress.total), (170_014, 170_014));
        assert_eq!(std::fs::read(home.join("site").join("css").join("style.css")).unwrap(), big(100_000));
        assert_eq!(std::fs::read(home.join("photo.jpg")).unwrap(), big(70_000));

        // There already: nothing sent unless told to replace.
        std::fs::write(&photo, "nouvelle").unwrap();
        let again = upload(&mut sftp, &[photo.clone()], "/home/alex", false, &mut self::progress());
        assert!(matches!(again, Err(Fail::Said { why: Why::Exists, ref path, .. }) if path == "photo.jpg"));
        assert_eq!(std::fs::read(home.join("photo.jpg")).unwrap(), big(70_000));
        upload(&mut sftp, &[photo.clone(), site.clone()], "/home/alex", true, &mut self::progress()).unwrap();
        assert_eq!(std::fs::read_to_string(home.join("photo.jpg")).unwrap(), "nouvelle");
        // No temporary file left over there.
        let names: Vec<String> = sorted(sftp.list("/home/alex").unwrap().1).into_iter().map(|entry| entry.name).collect();
        assert_eq!(names, [".bashrc", "notes.md", "photo.jpg", "projets", "site"]);

        // Back here, into a folder: a second time, numbered.
        let into = tempfile::tempdir().unwrap();
        let paths = ["/home/alex/site".to_owned(), "/home/alex/notes.md".to_owned()];
        let fetched = download(&mut sftp, &paths, into.path(), true, &mut self::progress()).unwrap();
        assert_eq!(fetched, Transferred { files: 3, bytes: 100_021 });
        assert_eq!(std::fs::read(into.path().join("site").join("css").join("style.css")).unwrap(), big(100_000));
        download(&mut sftp, &paths, into.path(), true, &mut self::progress()).unwrap();
        assert!(into.path().join("site (2)").join("index.html").is_file());
        assert_eq!(std::fs::read_to_string(into.path().join("notes (2).md")).unwrap(), "# notes");
        // One file, where the save dialog said.
        let chosen = into.path().join("mes notes.md");
        download(&mut sftp, &["/home/alex/notes.md".to_owned()], &chosen, false, &mut self::progress()).unwrap();
        assert_eq!(std::fs::read_to_string(&chosen).unwrap(), "# notes");
        let folder = download(&mut sftp, &["/home/alex/site".to_owned()], &chosen, false, &mut self::progress());
        assert!(folder.is_err());
        let left: Vec<_> = std::fs::read_dir(into.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.ends_with(".cm-part"))
            .collect();
        assert!(left.is_empty(), "left over: {left:?}");
    }

    #[test]
    fn a_cancelled_download_leaves_nothing() {
        let (_root, home, mut sftp) = served();
        std::fs::write(home.join("big.bin"), big(3_000_000)).unwrap();
        let into = tempfile::tempdir().unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut progress = Progress::new(None, "t2", cancel.clone());
        cancel.store(true, Ordering::Relaxed);
        let fetched = download(&mut sftp, &["/home/alex/big.bin".to_owned()], &into.path().join("big.bin"), false, &mut progress);
        assert!(matches!(fetched, Err(Fail::Cancelled)));
        assert_eq!(std::fs::read_dir(into.path()).unwrap().count(), 0);
    }

    #[test]
    fn names_a_login_shell_that_talks() {
        let started = Sftp::start(std::io::Cursor::new(b"Bienvenue sur vps-ovh\n".to_vec()), Vec::new());
        assert!(matches!(started, Err(Fail::Lost(why)) if why.contains(".bashrc")));
        let started = Sftp::start(std::io::Cursor::new(Vec::new()), Vec::new());
        assert!(matches!(started, Err(Fail::Lost(why)) if why == CLOSED));
    }

    #[test]
    fn takes_paths_and_names() {
        assert!(name_ok("notes.md") && name_ok(".bashrc") && name_ok("a b ' \" $(x)"));
        let long = "x".repeat(256);
        for bad in ["", ".", "..", "a/b", "a\0b", long.as_str()] {
            assert!(!name_ok(bad), "{bad:?}");
        }
        assert_eq!(expand("~", "/home/alex").unwrap(), "/home/alex");
        assert_eq!(expand("~/projets", "/home/alex").unwrap(), "/home/alex/projets");
        assert_eq!(expand("/etc", "/home/alex").unwrap(), "/etc");
        for bad in ["projets", "~alex", "", "/a\0b"] {
            assert!(matches!(expand(bad, "/home/alex"), Err(Fail::Invalid(_))), "{bad:?}");
        }
        // What is acted on is plain: a trailing `/` would lead through a
        // link (`rm -r lien/` empties the folder it leads to), `..` would
        // act elsewhere than what was checked.
        for good in ["/", "/home/alex", "/home/alex/a b ' \" $(x)", "/home/alex/...", "/home/alex/-n"] {
            assert!(plain_ok(good), "{good:?}");
        }
        for bad in ["", "home", "/home/alex/lien/", "/home//alex", "/home/alex/.", "/home/alex/..", "/home/./alex", "/a\0b"] {
            assert!(!plain_ok(bad), "{bad:?}");
        }
        assert!(checked("/home/alex/lien/").is_err());
        assert_eq!(checked("/home/alex/lien").unwrap(), "/home/alex/lien");
        assert_eq!(normalize("/home//alex/./projets/../notes.md"), "/home/alex/notes.md");
        assert_eq!(normalize("/.."), "/");
        assert_eq!(join("/", "etc"), "/etc");
        assert_eq!(join("/home/alex", "notes.md"), "/home/alex/notes.md");
        assert_eq!(parent("/home/alex/notes.md"), "/home/alex");
        assert_eq!(parent("/etc"), "/");
        assert_eq!(parent("/"), "/");
        assert_eq!(base_name("/home/alex/projets/"), "projets");
        assert_eq!(part_name("notes.md"), ".notes.md.cm-part");
        assert!(part_name(&"é".repeat(200)).len() <= 255);
        assert_eq!(part_path(Path::new("/tmp/a.txt")), Path::new("/tmp/a.txt.cm-part"));
        assert!(transfer_id_ok("0b6f8a3e-2c1d-4e5f-9a8b-7c6d5e4f3a2b"));
        assert!(!transfer_id_ok("") && !transfer_id_ok("../x") && !transfer_id_ok(&"a".repeat(65)));
    }

    #[test]
    fn names_files_as_this_computer_takes_them() {
        assert_eq!(local_name("notes.md", true), "notes.md");
        assert_eq!(local_name("a:b*c?.txt", true), "a_b_c_.txt");
        assert_eq!(local_name("fin. ", true), "fin");
        assert_eq!(local_name("CON", true), "_CON");
        assert_eq!(local_name("nul.txt", true), "_nul.txt");
        assert_eq!(local_name("com1", true), "_com1");
        assert_eq!(local_name("com10", true), "com10");
        assert_eq!(local_name("console", true), "console");
        assert_eq!(local_name("..", true), "_");
        assert_eq!(local_name("a:b", false), "a:b");
        assert_eq!(local_name("..", false), "_");
        assert_eq!(numbered("notes.md", 2), "notes (2).md");
        assert_eq!(numbered("projets", 3), "projets (3)");
        assert_eq!(numbered(".bashrc", 2), ".bashrc (2)");
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("notes.md"), "").unwrap();
        assert_eq!(free_local(dir.path(), "notes.md", &[]), dir.path().join("notes (2).md"));
        assert_eq!(free_local(dir.path(), "autre.md", &[dir.path().join("autre.md")]), dir.path().join("autre (2).md"));
        assert_eq!(free_local(dir.path(), "neuf.md", &[]), dir.path().join("neuf.md"));
    }

    #[test]
    fn logs_in_for_the_sftp_subsystem_only() {
        let login = vec!["-i".to_owned(), "C:\\Users\\a\\.ssh\\id".to_owned(), "--".to_owned(), "alex@vps".to_owned()];
        let words = sftp_words(login);
        assert_eq!(words[words.len() - 3..], ["--", "alex@vps", "sftp"]);
        let subsystem = words.iter().position(|word| word == "-s").unwrap();
        assert!(subsystem < words.iter().position(|word| word == "--").unwrap());
        assert!(words.windows(2).any(|pair| pair == ["-o", "BatchMode=yes"]));
        // A `RemoteCommand` or `RequestTTY` in ~/.ssh/config doesn't apply.
        assert!(words.windows(2).any(|pair| pair == ["-o", "RemoteCommand=none"]));
        assert!(words.iter().any(|word| word == "-T"));
    }

    #[test]
    fn says_why_ssh_did_not_get_in() {
        let said = "Warning: Permanently added 'vps' (ED25519) to the list of known hosts.\nalex@vps: Permission denied (publickey).\n";
        assert!(ssh_failed(said, false).unwrap().contains("installe la clé"));
        assert!(ssh_failed(said, true).unwrap().contains("verrouillée"));
        assert!(ssh_failed("subsystem request failed on channel 0\n", false).unwrap().contains("Subsystem sftp"));
        assert_eq!(
            ssh_failed("ssh: connect to host vps port 22: Connection timed out\n", false).as_deref(),
            Some("ssh: connect to host vps port 22: Connection timed out")
        );
        assert_eq!(ssh_failed("", false), None);
    }

    #[test]
    fn gives_wsl_each_path_as_its_own_argument() {
        let nasty = "/home/alex/a'b; rm -rf ~ $(id) `x` \"q\"\nz";
        let words = wsl_words(Some(LIST), &[nasty, FOUND]);
        assert_eq!(words, ["env", "LC_ALL=C", "sh", "-c", LIST, "sh", nasty, FOUND]);
        assert_eq!(wsl_words(None, &["cat", "--", nasty]), ["env", "LC_ALL=C", "cat", "--", nasty]);
        // The scripts take paths as "$1", "$2": always quoted, never spliced
        // in; one line each, for a Windows command line.
        for script in [LIST, MOVE, SAVE, HOME] {
            assert!(!script.contains('\n'), "{script}");
            for word in ["$1", "$2", "$3"] {
                assert!(!script.contains(&format!(" {word}")), "{word} unquoted in {script}");
            }
        }
        // Never an empty argument: `-` says "none".
        assert_eq!(save_args(None, None), ["-", "-"]);
        assert_eq!(save_args(Some(0o100_640), Some(1_700_000_000)), ["640", "1700000000"]);
        assert_eq!(save_args(None, Some(1_700_000_000)), ["-", "1700000000"]);
        // A cancelled upload's temporary file, removed, isn't made again.
        assert!(SAVE.contains("touch -c "));
    }

    #[test]
    fn errors_name_the_file_not_its_temporary_name() {
        let (_root, _home, mut sftp) = served();
        let here = tempfile::tempdir().unwrap();
        let photo = here.path().join("photo.jpg");
        std::fs::write(&photo, big(1000)).unwrap();
        let sent = upload(&mut sftp, &[photo], "/home/alex/nope", false, &mut progress());
        assert!(
            matches!(sent, Err(Fail::Said { why: Why::NotFound, ref path, .. }) if path == "/home/alex/nope/photo.jpg"),
            "{sent:?}"
        );
        let into = here.path().join("nope").join("notes.md");
        let fetched = download(&mut sftp, &["/home/alex/notes.md".to_owned()], &into, false, &mut progress());
        assert!(matches!(fetched, Err(Fail::Local(ref path, _)) if *path == into), "{fetched:?}");
        // OpenSSH's bare "Failure" isn't repeated after the path.
        let body = Packet::new(STATUS).u32(4).str("Failure").str("").done();
        let error = refused(STATUS, &body[5..], "/home/alex/x").into_error();
        assert_eq!(error.to_string(), "La machine refuse : /home/alex/x");
    }

    /// This computer's files, as the explorer sees them: by the app itself.
    #[cfg(unix)]
    #[test]
    fn here_round_trip() {
        let mut here = Here;
        assert!(here.home().unwrap().starts_with('/'));
        let dir = tempfile::tempdir().unwrap();
        let base = std::fs::canonicalize(dir.path()).unwrap().to_str().unwrap().to_owned();
        let folder = format!("{base}/a b 'q' $(id)");
        here.mkdir(&folder).unwrap();
        assert!(matches!(here.mkdir(&folder), Err(Fail::Said { why: Why::Exists, .. })));

        let file = format!("{folder}/notes.md");
        let written = here.write(&mut &b"hello"[..], &file, Some(0o600), Some(1_700_000_000), &mut |_| true).unwrap();
        assert_eq!(written, 5);
        let entry = here.lstat(&file).unwrap().unwrap();
        assert_eq!((entry.name.as_str(), entry.kind, entry.size), ("notes.md", Kind::File, 5));
        assert_eq!((entry.mode, entry.modified), (Some(0o600), Some(1_700_000_000)));
        let mut read = Vec::new();
        assert_eq!(here.read(&file, &mut read, &mut |_| true).unwrap(), 5);
        assert_eq!(read, b"hello");
        assert!(matches!(here.read(&file, &mut Vec::new(), &mut |_| false), Err(Fail::Cancelled)));

        // A link: listed as what it leads to, removed alone.
        std::os::unix::fs::symlink(&folder, format!("{base}/link")).unwrap();
        let (path, mut entries) = here.list(&base).unwrap();
        assert_eq!(path, base);
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        let seen: Vec<_> = entries.iter().map(|entry| (entry.name.as_str(), entry.kind, entry.link)).collect();
        assert_eq!(seen, vec![("a b 'q' $(id)", Kind::Dir, false), ("link", Kind::Dir, true)]);
        assert_eq!(here.list(&format!("{base}/link")).unwrap().0, folder);
        here.remove_tree(&format!("{base}/link")).unwrap();
        assert!(here.lstat(&file).unwrap().is_some());

        let other = format!("{folder}/other.md");
        here.write(&mut &b"x"[..], &other, None, None, &mut |_| true).unwrap();
        assert!(matches!(here.rename(&other, &file, false), Err(Fail::Said { why: Why::Exists, .. })));
        here.rename(&other, &file, true).unwrap();
        assert_eq!(here.lstat(&file).unwrap().unwrap().size, 1);

        assert!(matches!(here.list(&file), Err(Fail::Said { why: Why::NotDir, .. })));
        assert!(matches!(here.list("/nope-cm"), Err(Fail::Said { why: Why::NotFound, .. })));
        assert!(here.lstat("/nope-cm").unwrap().is_none());
        here.remove_tree(&folder).unwrap();
        assert!(here.lstat(&folder).unwrap().is_none());
        assert!(matches!(here.remove_tree(&folder), Err(Fail::Said { why: Why::NotFound, .. })));
    }

    /// The commands WSL runs, tried right here.
    #[cfg(target_os = "linux")]
    #[test]
    fn local_round_trip() {
        let mut here = Wsl { distro: None, user: None };
        assert!(here.home().unwrap().starts_with('/'));
        let base = format!("/tmp/cm-files-local-{}", std::process::id());
        here.mkdir(&base).unwrap();
        let name = format!("{base}/a b 'q' $(id)");
        here.mkdir(&name).unwrap();
        let (path, entries) = here.list(&base).unwrap();
        assert_eq!(path, base);
        assert_eq!(entries.iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>(), vec!["a b 'q' $(id)"]);
        assert!(matches!(here.list("/nope-cm"), Err(Fail::Said { why: Why::NotFound, .. })));
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// Through the real wsl.exe, in the first distribution that runs (none
    /// is started): names with quotes, spaces, `$(…)`, `%…%` and a newline
    /// cross the Windows command line as they are. By hand, on Windows:
    /// `cargo test --lib -- --ignored files::tests::wsl_round_trip`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn wsl_round_trip() {
        let mut list = Command::new("wsl.exe");
        list.args(["-l", "--running", "-q"]).stdin(Stdio::null());
        let listed = crate::ssh::hidden(&mut list).output().unwrap();
        let distro = decode(&listed.stdout)
            .lines()
            .map(|line| line.trim().trim_start_matches('\u{feff}').to_owned())
            .find(|name| crate::wsl::distro_ok(name) && !name.starts_with("docker-desktop"));
        let Some(distro) = distro else {
            eprintln!("no WSL distribution runs: nothing tried");
            return;
        };
        let mut wsl = Wsl { distro: Some(distro), user: None };
        assert!(wsl.home().unwrap().starts_with('/'));
        let base = format!("/tmp/cm-files-test-{}", std::process::id());
        wsl.mkdir(&base).unwrap();
        let tried = (|| -> Done<()> {
            let nasty = "a b 'q' \"d\" \\\"e\\\" $(id) `x` -n é;&|<>%PATH% \\";
            let lined = "deux\nlignes";
            let bytes = big(300_000);
            wsl.write(&mut bytes.as_slice(), &join(&base, nasty), Some(0o640), Some(1_700_000_000), &mut |_| true)?;
            // No mode, a time: nothing shifts into the mode's place.
            wsl.write(&mut &b"neuf"[..], &join(&base, lined), None, Some(1_600_000_000), &mut |_| true)?;
            let (resolved, entries) = wsl.list(&base)?;
            assert_eq!(resolved, base);
            let entries = sorted(entries);
            assert_eq!(entries.len(), 2, "{entries:?}");
            assert_eq!(
                entries[0],
                Entry { name: nasty.into(), kind: Kind::File, link: false, size: 300_000, modified: Some(1_700_000_000), mode: Some(0o640) }
            );
            assert_eq!((entries[1].name.as_str(), entries[1].size, entries[1].modified), (lined, 4, Some(1_600_000_000)));
            let mut fetched = Vec::new();
            wsl.read(&join(&base, nasty), &mut fetched, &mut |_| true)?;
            assert!(fetched == bytes, "the fetched bytes differ");
            assert!(matches!(wsl.rename(&join(&base, lined), &join(&base, nasty), false), Err(Fail::Said { why: Why::Exists, .. })));
            wsl.rename(&join(&base, lined), &join(&base, nasty), true)?;
            let mut fetched = Vec::new();
            wsl.read(&join(&base, nasty), &mut fetched, &mut |_| true)?;
            assert_eq!(fetched, b"neuf");
            assert_eq!(wsl.lstat(&join(&base, lined))?, None);
            assert!(matches!(wsl.mkdir(&join(&base, nasty)), Err(Fail::Said { why: Why::Exists, .. })));
            Ok(())
        })();
        let removed = wsl.remove_tree(&base);
        tried.unwrap();
        removed.unwrap();
        assert_eq!(wsl.lstat(&base).unwrap(), None);
    }

    #[test]
    fn reads_what_find_prints() {
        let out = b"/home/alex\0d d 4096 1700000000.123 755 projets\0f f 7 1700000001.0000000000 644 notes.md\0l d 7 1700000002.0 777 lien vers projets\0l N 4 1700000003.0 777 mort\0s s 0 1700000004.0 755 sock\0f f 1 1.0 644 ..\0";
        let (path, entries) = parse_listing(out).unwrap();
        assert_eq!(path, "/home/alex");
        assert_eq!(
            entries[0],
            Entry { name: "projets".into(), kind: Kind::Dir, link: false, size: 4096, modified: Some(1_700_000_000), mode: Some(0o755) }
        );
        assert_eq!((entries[1].kind, entries[1].size), (Kind::File, 7));
        assert_eq!((entries[2].name.as_str(), entries[2].kind, entries[2].link), ("lien vers projets", Kind::Dir, true));
        assert_eq!((entries[3].kind, entries[3].link), (Kind::Other, true));
        assert_eq!(entries[4].kind, Kind::Other);
        assert_eq!(entries.len(), 5, "`..` is no name");
        assert!(parse_listing(b"cd: nope").is_none());
    }

    #[test]
    fn tells_what_wsl_refused() {
        assert!(matches!(wsl_failed(b"find: '/root': Permission denied\n", "/root"), Fail::Said { why: Why::Permission, .. }));
        assert!(matches!(wsl_failed(b"No such file\n", "/x"), Fail::Said { why: Why::NotFound, .. }));
        assert!(matches!(wsl_failed(b"mkdir: cannot create directory '/x': File exists\n", "/x"), Fail::Said { why: Why::Exists, .. }));
        let utf16: Vec<u8> = "Erreur WSL\r\n".encode_utf16().flat_map(|unit| unit.to_le_bytes()).collect();
        assert!(matches!(wsl_failed(&utf16, "/x"), Fail::Said { why: Why::Other, said, .. } if said == "Erreur WSL"));
    }

    #[test]
    fn says_errors_in_plain_words() {
        let error = Fail::Said { why: Why::Permission, path: "/root".into(), said: "Permission denied".into() }.into_error();
        assert_eq!(error.to_string(), "Permission refusée : /root");
        assert!(matches!(Fail::Cancelled.into_error(), AppError::Remote { code, .. } if code == "cancelled"));
        let local = local_err(std::io::Error::from(std::io::ErrorKind::PermissionDenied)).at(Path::new("/tmp/x"));
        assert!(local.into_error().to_string().contains("permission refusée"));
    }
}
