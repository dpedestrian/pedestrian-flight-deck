//! A small log of crashes and errors, kept on this PC, for the player to read and attach to a bug
//! report. The deck never sends it anywhere.
//!
//! In `logs` in the deck's data folder:
//! - `crash-log.txt`: one entry for each crash or error, added at the end. A start that finds it over
//!   [`MAX_LOG`] renames it to `crash-log.old.txt`, in place of the one before.
//! - `running-<id>.txt`: there while a deck runs, and held open by it. One that is left and that
//!   nobody holds is from a deck that did not close normally. This also tells of ends that cannot be
//!   logged: some crashes, a power cut, or Task Manager.
//!
//! An entry has the versions, how long the deck ran, whether it was connected, the kind of error and
//! where in the program it was: offsets, which `tools/crash-lines.ps1` turns into lines of code with
//! the release's symbol file. It holds no memory contents, and text in quotes, which could be data,
//! is left out of messages.

use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use crate::migrate::IDENTIFIER;

const LOG: &str = "crash-log.txt";
const OLD_LOG: &str = "crash-log.old.txt";
const MAX_LOG: u64 = 100 * 1024;
/// A fault that repeats must not fill the log.
const MAX_ERRORS: usize = 20;
const MAX_MESSAGE: usize = 600;
const FRAMES: usize = 24;

/// How the last run of the deck ended, if not normally.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LastRun {
    /// It crashed, and the log says where.
    Crashed,
    /// Not known: a crash that could not be logged, or something else ended it.
    Unclear,
}

struct Run {
    folder: PathBuf,
    /// The log's path as Windows takes it, made ready for a crash.
    log_wide: Vec<u16>,
    /// When it started and its process id: "2026-12-28 13:03:39 #1234".
    id: String,
    /// "Deck 0.3.0 (release), Windows 10.0.26300".
    versions: String,
    started: Instant,
    marker: Mutex<Option<(PathBuf, File)>>,
    last: Mutex<Option<LastRun>>,
    errors: Mutex<HashSet<String>>,
}

static RUN: OnceLock<Run> = OnceLock::new();
static CONNECTED: AtomicBool = AtomicBool::new(false);

/// Text of a fixed size: a crash can be in the memory allocator, so its entry is made without it.
struct Text<const N: usize> {
    bytes: [u8; N],
    len: usize,
}

impl<const N: usize> Text<N> {
    const fn new() -> Self {
        Self { bytes: [0; N], len: 0 }
    }
    fn as_bytes(&self) -> &[u8] {
        &self.bytes[..self.len]
    }
}

impl<const N: usize> std::fmt::Write for Text<N> {
    /// What does not fit is left out.
    fn write_str(&mut self, text: &str) -> std::fmt::Result {
        let n = text.len().min(N - self.len);
        self.bytes[self.len..self.len + n].copy_from_slice(&text.as_bytes()[..n]);
        self.len += n;
        Ok(())
    }
}

/// The deck's log folder.
pub fn folder() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|local| Path::new(&local).join(IDENTIFIER).join("logs"))
}

/// Starts watching for crashes. Never stops the app from starting.
pub fn start() {
    let Some(folder) = folder() else { return };
    if let Err(error) = fs::create_dir_all(&folder) {
        eprintln!("could not make the log folder: {error}");
        return;
    }
    let mut id = Text::<64>::new();
    let _ = write!(id, "{} #{}", native::now(), std::process::id());
    let id = String::from_utf8_lossy(id.as_bytes()).into_owned();
    let last = look_back(&folder);
    let marker = hold_marker(&folder, &id).map_err(|e| eprintln!("could not mark the deck as running: {e}")).ok();
    let run = Run {
        log_wide: native::wide(&folder.join(LOG)),
        folder,
        id,
        versions: format!(
            "Deck {} ({}), Windows {}",
            env!("CARGO_PKG_VERSION"),
            if cfg!(debug_assertions) { "dev" } else { "release" },
            native::windows_version()
        ),
        started: Instant::now(),
        marker: Mutex::new(marker),
        last: Mutex::new(last),
        errors: Mutex::default(),
    };
    if RUN.set(run).is_err() {
        return;
    }
    native::watch();
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        before(info);
        let message = info.payload().downcast_ref::<&str>().copied().or_else(|| info.payload().downcast_ref::<String>().map(String::as_str));
        let at = info.location().map_or_else(String::new, |l| format!(" at {}:{}", short_path(l.file()), l.line()));
        let mut stack = Text::<1024>::new();
        native::write_stack(&mut stack);
        note_error("ERROR", &format!("{}{at}", clean(message.unwrap_or("no message"))), &String::from_utf8_lossy(stack.as_bytes()));
    }));
}

/// The deck closes normally.
pub fn closed() {
    let held = RUN.get().and_then(|run| locked(&run.marker).take());
    if let Some((path, file)) = held {
        drop(file);
        let _ = fs::remove_file(path);
    }
}

pub fn note_connected(connected: bool) {
    CONNECTED.store(connected, Ordering::Relaxed);
}

/// How the last run ended, if not normally. Told once.
pub fn last_run() -> Option<LastRun> {
    locked(&RUN.get()?.last).take()
}

/// An error in the window's own code, which does not end the deck.
pub fn note_window_error(message: &str) {
    note_error("WINDOW ERROR", &clean(message), "");
}

/// Adds an entry, unless this run had the same one before or too many.
fn note_error(kind: &str, message: &str, stack: &str) {
    let Some(run) = RUN.get() else { return };
    {
        let mut seen = locked(&run.errors);
        if seen.len() >= MAX_ERRORS || !seen.insert(format!("{kind} {message}")) {
            return;
        }
    }
    let mut entry = Text::<4096>::new();
    write_head(&mut entry, kind, run);
    let _ = write!(entry, "{message}\r\n{stack}\r\n");
    if let Err(error) = append(&run.folder, entry.as_bytes()) {
        eprintln!("could not write to the crash log: {error}");
    }
}

fn append(folder: &Path, entry: &[u8]) -> io::Result<()> {
    OpenOptions::new().append(true).create(true).open(folder.join(LOG))?.write_all(entry)
}

/// The first lines of every entry. Uses no memory but `to`.
fn write_head<const N: usize>(to: &mut Text<N>, kind: &str, run: &Run) {
    let minutes = run.started.elapsed().as_secs() / 60;
    let _ = write!(
        to,
        "{}  {kind}  [run {}]\r\n{}, running for {} h {} min, {}\r\n",
        native::now(),
        run.id,
        run.versions,
        minutes / 60,
        minutes % 60,
        if CONNECTED.load(Ordering::Relaxed) { "connected" } else { "not connected" }
    );
}

/// Looks for decks that did not close normally, notes them in the log, and starts a new log if this one
/// is full.
fn look_back(folder: &Path) -> Option<LastRun> {
    let log = folder.join(LOG);
    let text = fs::read(&log).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
    let mut last = None;
    for file in fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        if !(name.starts_with("running-") && name.ends_with(".txt")) {
            continue;
        }
        let id = fs::read_to_string(file.path()).unwrap_or_default();
        if fs::remove_file(file.path()).is_err() {
            continue; // Another deck is running now, and holds it.
        }
        let id: String = id.trim().chars().take(64).collect();
        if !id.is_empty() && text.contains(&format!("  CRASH  [run {id}]")) {
            last = Some(LastRun::Crashed);
            continue;
        }
        last = last.or(Some(LastRun::Unclear));
        let entry = format!(
            "{}  NOT CLOSED NORMALLY  [run {id}]\r\nFound at the next start. Either a crash that could not be logged, or the deck was ended from outside: Task Manager, a power cut or a forced restart.\r\n\r\n",
            native::now()
        );
        let _ = append(folder, entry.as_bytes());
    }
    if fs::metadata(&log).is_ok_and(|m| m.len() > MAX_LOG) {
        let _ = fs::rename(&log, folder.join(OLD_LOG));
    }
    last
}

/// Makes this run's marker and holds it, so that no other deck can delete it while this one runs.
fn hold_marker(folder: &Path, id: &str) -> io::Result<(PathBuf, File)> {
    let path = folder.join(format!("running-{}.txt", std::process::id()));
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        options.share_mode(FILE_SHARE_READ);
    }
    let mut file = options.open(&path)?;
    file.write_all(id.as_bytes())?;
    Ok((path, file))
}

/// A message without what could be data or a name: text in double quotes, the user's folder, control
/// characters, and all beyond [`MAX_MESSAGE`].
fn clean(message: &str) -> String {
    let mut text = message.to_owned();
    if let Some(home) = std::env::var("USERPROFILE").ok().filter(|home| home.len() > 3) {
        text = text.replace(&home, "~").replace(&home.replace('\\', "/"), "~").replace(&home.replace('\\', "\\\\"), "~");
    }
    let mut kept = String::new();
    for (i, part) in text.split('"').enumerate() {
        // Every second part is in quotes; one that never ends counts too.
        kept.push_str(if i % 2 == 0 { part } else { "\"...\"" });
    }
    kept.chars().map(|c| if c.is_control() { ' ' } else { c }).take(MAX_MESSAGE).collect()
}

/// The end of a source file's path, without the folders of the PC it was built on.
fn short_path(path: &str) -> String {
    let parts: Vec<_> = path.split(['/', '\\']).collect();
    parts[parts.len().saturating_sub(3)..].join("/")
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// For trying the log out, in dev builds only: PFD_TEST_CRASH=crash or =panic, five seconds after the start.
#[cfg(debug_assertions)]
pub fn test_crash() {
    let Ok(kind) = std::env::var("PFD_TEST_CRASH") else { return };
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        if kind == "panic" {
            panic!("a test panic with \"a secret\" in it");
        }
        // SAFETY: none. This is meant to crash.
        unsafe { std::ptr::null_mut::<u8>().wrapping_add(16).write_volatile(1) };
    });
}

#[cfg(windows)]
mod native {
    use std::ffi::c_void;
    use std::fmt::Write;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::{write_head, Text, FRAMES, RUN};

    #[repr(C)]
    #[derive(Default)]
    struct SystemTime {
        year: u16,
        month: u16,
        weekday: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        millis: u16,
    }

    #[repr(C)]
    struct VersionInfo {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }

    #[repr(C)]
    struct ExceptionRecord {
        code: u32,
        flags: u32,
        next: *const ExceptionRecord,
        address: *const c_void,
        count: u32,
        information: [usize; 15],
    }

    #[repr(C)]
    struct ExceptionPointers {
        record: *const ExceptionRecord,
        context: *const c_void,
    }

    type Filter = unsafe extern "system" fn(*const ExceptionPointers) -> i32;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(time: *mut SystemTime);
        fn SetUnhandledExceptionFilter(filter: Option<Filter>) -> Option<Filter>;
        fn CreateFileW(name: *const u16, access: u32, share: u32, security: *const c_void, disposition: u32, flags: u32, template: *const c_void) -> *mut c_void;
        fn WriteFile(file: *mut c_void, data: *const u8, size: u32, written: *mut u32, overlapped: *mut c_void) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn GetModuleHandleW(name: *const u16) -> *const c_void;
        fn GetModuleFileNameW(module: *const c_void, name: *mut u16, size: u32) -> u32;
        fn RtlPcToFileHeader(address: *const c_void, base: *mut *const c_void) -> *const c_void;
        fn RtlCaptureStackBackTrace(skip: u32, count: u32, frames: *mut *const c_void, hash: *mut u32) -> u16;
    }
    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(info: *mut VersionInfo) -> i32;
    }

    /// The local time, as "2026-12-28 13:03:39". Uses no allocated memory.
    pub struct Now(SystemTime);
    pub fn now() -> Now {
        let mut time = SystemTime::default();
        // SAFETY: `time` is a valid SYSTEMTIME to write to.
        unsafe { GetLocalTime(&mut time) };
        Now(time)
    }
    impl std::fmt::Display for Now {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            let t = &self.0;
            write!(f, "{}-{:02}-{:02} {:02}:{:02}:{:02}", t.year, t.month, t.day, t.hour, t.minute, t.second)
        }
    }

    pub fn windows_version() -> String {
        let mut info = VersionInfo { size: size_of::<VersionInfo>() as u32, major: 0, minor: 0, build: 0, platform: 0, service_pack: [0; 128] };
        // SAFETY: `info` is a valid OSVERSIONINFOW with its size filled in.
        unsafe { RtlGetVersion(&mut info) };
        format!("{}.{}.{}", info.major, info.minor, info.build)
    }

    /// A path as the Windows calls take it: UTF-16 that ends with a zero.
    pub fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain([0]).collect()
    }

    pub fn watch() {
        // SAFETY: `on_crash` has the signature of an exception filter and stays valid for good.
        unsafe { SetUnhandledExceptionFilter(Some(on_crash)) };
    }

    /// Where in the program an address is: "+0x1234" in the deck itself, "name.dll+0x1234" elsewhere.
    fn write_place<const N: usize>(to: &mut Text<N>, address: *const c_void) {
        let mut base = null();
        // SAFETY: both only look up which loaded module holds an address, without reading from it, and
        // write to local variables of the sizes given.
        unsafe {
            RtlPcToFileHeader(address, &mut base);
            if base.is_null() {
                let _ = write!(to, "{address:p}");
                return;
            }
            if base != GetModuleHandleW(null()) {
                let mut name = [0u16; 260];
                let len = (GetModuleFileNameW(base, name.as_mut_ptr(), name.len() as u32) as usize).min(name.len());
                let from = name[..len].iter().rposition(|c| *c == u16::from(b'\\')).map_or(0, |at| at + 1);
                for c in char::decode_utf16(name[from..len].iter().copied()) {
                    let _ = to.write_char(c.unwrap_or('?'));
                }
            }
        }
        let _ = write!(to, "+{:#x}", address as usize - base as usize);
    }

    /// "Called from: +0x1234, +0x2345, ...".
    pub fn write_stack<const N: usize>(to: &mut Text<N>) {
        let mut frames = [null(); FRAMES];
        // SAFETY: `frames` has room for the number of addresses asked for.
        let found = unsafe { RtlCaptureStackBackTrace(1, FRAMES as u32, frames.as_mut_ptr(), null_mut()) };
        let _ = to.write_str("Called from: ");
        for (i, frame) in frames.iter().take(usize::from(found)).enumerate() {
            let _ = to.write_str(if i == 0 { "" } else { ", " });
            write_place(to, *frame);
        }
        let _ = to.write_str("\r\n");
    }

    fn write_log(path: &[u16], entry: &[u8]) {
        const FILE_APPEND_DATA: u32 = 4;
        const SHARE_READ_WRITE: u32 = 3;
        const OPEN_ALWAYS: u32 = 4;
        // SAFETY: `path` ends with a zero, `entry` is as long as given, and the handle is closed once.
        unsafe {
            let file = CreateFileW(path.as_ptr(), FILE_APPEND_DATA, SHARE_READ_WRITE, null(), OPEN_ALWAYS, 0, null());
            if file as isize == -1 {
                return;
            }
            let mut written = 0;
            WriteFile(file, entry.as_ptr(), entry.len() as u32, &mut written, null_mut());
            CloseHandle(file);
        }
    }

    /// Windows calls this when nothing else dealt with an exception, just before it ends the deck. It
    /// allocates nothing, and lets Windows go on as usual afterwards, with its own crash dump if one is
    /// set up. The error goes to the file first, as finding the names of modules could fail too.
    unsafe extern "system" fn on_crash(pointers: *const ExceptionPointers) -> i32 {
        const CONTINUE_SEARCH: i32 = 0;
        static CRASHING: AtomicBool = AtomicBool::new(false);
        if CRASHING.swap(true, Ordering::SeqCst) {
            return CONTINUE_SEARCH;
        }
        let Some(run) = RUN.get() else { return CONTINUE_SEARCH };
        // SAFETY: Windows hands over valid pointers, for the time of this call.
        let Some(record) = (unsafe { pointers.as_ref().and_then(|p| p.record.as_ref()) }) else { return CONTINUE_SEARCH };
        let mut entry = Text::<1024>::new();
        write_head(&mut entry, "CRASH", run);
        let _ = write!(entry, "Error {:#010x}", record.code);
        const ACCESS_VIOLATION: u32 = 0xc000_0005;
        if record.code == ACCESS_VIOLATION && record.count >= 2 {
            let what = match record.information[0] {
                0 => "reading",
                1 => "writing",
                _ => "running",
            };
            let _ = write!(entry, " {what} address {:#x}", record.information[1]);
        }
        let _ = entry.write_str("\r\n");
        write_log(&run.log_wide, entry.as_bytes());

        let mut place = Text::<2048>::new();
        let _ = place.write_str("At: ");
        write_place(&mut place, record.address);
        let _ = place.write_str("\r\n");
        write_stack(&mut place);
        let _ = place.write_str("\r\n");
        write_log(&run.log_wide, place.as_bytes());
        CONTINUE_SEARCH
    }
}

#[cfg(not(windows))]
mod native {
    use super::Text;
    pub fn now() -> &'static str {
        "?"
    }
    pub fn windows_version() -> String {
        "?".into()
    }
    pub fn wide(_: &std::path::Path) -> Vec<u16> {
        Vec::new()
    }
    pub fn watch() {}
    pub fn write_stack<const N: usize>(_: &mut Text<N>) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("pfd-crash-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn tells_how_the_last_run_ended() {
        let folder = temp("last");
        assert_eq!(look_back(&folder), None);
        // A deck that runs now holds its marker: another start leaves it alone.
        let (path, file) = hold_marker(&folder, "A #1").unwrap();
        assert_eq!(look_back(&folder), None);
        assert!(path.exists());
        assert!(!folder.join(LOG).exists(), "nothing happened, so nothing is written");
        // It ended without closing.
        drop(file);
        assert_eq!(look_back(&folder), Some(LastRun::Unclear));
        assert!(!path.exists());
        assert!(fs::read_to_string(folder.join(LOG)).unwrap().contains("NOT CLOSED NORMALLY  [run A #1]"));
        assert_eq!(look_back(&folder), None, "told once");
        // It crashed, and logged it.
        drop(hold_marker(&folder, "B #2").unwrap());
        append(&folder, b"now  CRASH  [run B #2]\r\n").unwrap();
        assert_eq!(look_back(&folder), Some(LastRun::Crashed));
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn keeps_one_older_log() {
        let folder = temp("size");
        fs::write(folder.join(OLD_LOG), "oldest").unwrap();
        append(&folder, b"small").unwrap();
        look_back(&folder);
        assert_eq!(fs::read(folder.join(LOG)).unwrap(), b"small");
        append(&folder, &vec![b'x'; MAX_LOG as usize]).unwrap();
        look_back(&folder);
        assert!(!folder.join(LOG).exists());
        assert!(fs::read(folder.join(OLD_LOG)).unwrap().starts_with(b"smallxx"));
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn leaves_out_what_could_be_private() {
        assert_eq!(clean("bad \"some name\" in\nline"), "bad \"...\" in line");
        assert_eq!(clean("never \"closed name"), "never \"...\"");
        assert_eq!(clean("reading '0'"), "reading '0'");
        assert_eq!(clean(&"é".repeat(MAX_MESSAGE + 5)).chars().count(), MAX_MESSAGE);
        if let Ok(home) = std::env::var("USERPROFILE") {
            assert_eq!(clean(&format!("no file {home}\\x.txt")), "no file ~\\x.txt");
        }
        assert_eq!(short_path("C:\\a\\b\\crate-1.0\\src\\lib.rs"), "crate-1.0/src/lib.rs");
        assert_eq!(short_path("src/main.rs"), "src/main.rs");
    }

    #[test]
    fn fixed_text_stops_when_full() {
        let mut text = Text::<4>::new();
        write!(text, "ab{}", 12345).unwrap();
        assert_eq!(text.as_bytes(), b"ab12");
    }
}
