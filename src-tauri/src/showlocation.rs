//! Watches for the coordinates that the game copies when the player types `/showlocation` in its chat.
//!
//! Only if the player turned it on. Windows tells the deck when the clipboard changes, so nothing is
//! polled. Before the clipboard is opened at all, all of this must hold:
//! - the game's window is in front at that moment;
//! - no other program's window put the contents there;
//! - the contents don't carry one of the marks that ask programs like this one to stay away, as password
//!   managers set them;
//! - they are text.
//!
//! Then only the first few characters are looked at, and only a line of exactly the game's form counts.
//! Anything else is dropped on the spot: never kept, logged or passed on, not even that it was there. The
//! deck never writes to the clipboard here, and never types into the game.

use serde::Serialize;

/// Coordinates the game gave, in metres as far as their size tells, and when.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Seen {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// When the clipboard changed, by this PC's clock.
    pub at_unix_ms: i64,
}

/// The game's line has about 80 characters. Longer text is not looked at further.
const LONGEST: usize = 120;
/// Far more than the size of a star system, in metres.
const FARTHEST_M: f64 = 1e12;
/// The game writes six decimals.
const DECIMALS: usize = 6;

/// The three numbers of `Coordinates: x:1.000000 y:-2.000000 z:3.000000`. Only a line end may follow.
fn parse(text: &str) -> Option<[f64; 3]> {
    if text.len() > LONGEST {
        return None;
    }
    let line = text.strip_suffix('\n').map_or(text, |line| line.strip_suffix('\r').unwrap_or(line));
    let mut parts = line.strip_prefix("Coordinates: ")?.split(' ');
    let mut next = |label: &str| number(parts.next()?.strip_prefix(label)?);
    let found = [next("x:")?, next("y:")?, next("z:")?];
    parts.next().is_none().then_some(found)
}

fn number(text: &str) -> Option<f64> {
    let (whole, decimals) = text.strip_prefix('-').unwrap_or(text).split_once('.')?;
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|c| c.is_ascii_digit());
    if !digits(whole) || !digits(decimals) || decimals.len() != DECIMALS || (whole.len() > 1 && whole.starts_with('0')) {
        return None;
    }
    text.parse::<f64>().ok().filter(|value| value.is_finite() && value.abs() <= FARTHEST_M)
}

#[cfg(windows)]
pub use native::{watch, Watch};

#[cfg(windows)]
mod native {
    use std::sync::mpsc;
    use std::time::Duration;

    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{HGLOBAL, HWND, LPARAM, WPARAM};
    use windows::Win32::System::DataExchange::{
        AddClipboardFormatListener, CloseClipboard, GetClipboardData, GetClipboardOwner, GetClipboardSequenceNumber,
        IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW, RemoveClipboardFormatListener,
    };
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, GetMessageW, GetWindowThreadProcessId, PeekMessageW, PostThreadMessageW,
        HWND_MESSAGE, MSG, PM_NOREMOVE, WINDOW_EX_STYLE, WINDOW_STYLE, WM_CLIPBOARDUPDATE, WM_QUIT,
    };

    use super::{parse, Seen, LONGEST};
    use crate::game_window::GameWindow;

    const CF_UNICODETEXT: u32 = 13;
    /// Marks that a program puts beside its text to keep clipboard tools away. The first two say so by being
    /// there. The others can also hold a yes; the game sets none of them, so the deck keeps away either way.
    const KEEP_AWAY: [PCWSTR; 4] = [
        w!("ExcludeClipboardContentFromMonitorProcessing"),
        w!("Clipboard Viewer Ignore"),
        w!("CanIncludeInClipboardHistory"),
        w!("CanUploadToCloudClipboard"),
    ];
    /// Another program may have the clipboard open for a moment.
    const TRIES: u32 = 5;
    const TRY_AGAIN: Duration = Duration::from_millis(10);
    /// News this old, such as after the PC slept, no longer tells what was in front when it came.
    const TOO_LATE_MS: u32 = 2000;

    /// A running watcher. Dropping it stops it.
    pub struct Watch {
        thread: u32,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl Drop for Watch {
        fn drop(&mut self) {
            // SAFETY: the thread is still there, as it is only joined here.
            let told = unsafe { PostThreadMessageW(self.thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
            if let Some(handle) = self.handle.take().filter(|_| told.is_ok()) {
                let _ = handle.join();
            }
        }
    }

    /// Calls `send` for each line of coordinates that arrives while `game` gives the game's window in front.
    pub fn watch(
        game: impl Fn() -> Option<GameWindow> + Send + 'static,
        send: impl Fn(Seen) + Send + 'static,
    ) -> Result<Watch, String> {
        let (ready, started) = mpsc::channel();
        let handle = std::thread::Builder::new()
            .name("showlocation".into())
            .spawn(move || listen(&ready, &game, &send))
            .map_err(|e| e.to_string())?;
        match started.recv() {
            Ok(Ok(thread)) => Ok(Watch { thread, handle: Some(handle) }),
            Ok(Err(error)) => Err(error),
            Err(_) => Err("The clipboard watcher did not start".into()),
        }
    }

    fn listen(ready: &mpsc::Sender<Result<u32, String>>, game: &dyn Fn() -> Option<GameWindow>, send: &dyn Fn(Seen)) {
        // SAFETY: the window belongs to this thread, which makes, uses and destroys it. It is never shown, and
        // the message is posted, so the loop sees it and no window procedure of our own is needed.
        unsafe {
            let window = match CreateWindowExW(
                WINDOW_EX_STYLE(0), w!("STATIC"), w!(""), WINDOW_STYLE(0), 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None,
            ) {
                Ok(window) => window,
                Err(error) => {
                    let _ = ready.send(Err(error.to_string()));
                    return;
                }
            };
            let mut message = MSG::default();
            // Makes the thread's message queue, so that Watch's drop can post to it from now on.
            let _ = PeekMessageW(&mut message, None, 0, 0, PM_NOREMOVE);
            if let Err(error) = AddClipboardFormatListener(window) {
                let _ = DestroyWindow(window);
                let _ = ready.send(Err(error.to_string()));
                return;
            }
            let marks = KEEP_AWAY.map(|name| RegisterClipboardFormatW(name));
            let _ = ready.send(Ok(GetCurrentThreadId()));
            let mut seen = GetClipboardSequenceNumber(); // What is there already is none of the deck's business.
            while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                if message.message != WM_CLIPBOARDUPDATE {
                    continue;
                }
                let age = GetTickCount().wrapping_sub(message.time);
                let at_unix_ms = crate::game_log::now_unix_ms() - i64::from(age);
                let now = GetClipboardSequenceNumber();
                if now == seen || age > TOO_LATE_MS {
                    continue;
                }
                seen = now;
                if let Some([x, y, z]) = read(window, now, &marks, game) {
                    send(Seen { x, y, z, at_unix_ms });
                }
            }
            let _ = RemoveClipboardFormatListener(window);
            let _ = DestroyWindow(window);
        }
    }

    /// The coordinates in the clipboard, if it holds them and may be looked at (see the top of the file).
    unsafe fn read(window: HWND, change: u32, marks: &[u32], game: &dyn Fn() -> Option<GameWindow>) -> Option<[f64; 3]> {
        let game = game()?;
        // None of these opens the clipboard.
        if marks.iter().any(|mark| *mark != 0 && IsClipboardFormatAvailable(*mark).is_ok()) {
            return None;
        }
        IsClipboardFormatAvailable(CF_UNICODETEXT).ok()?;
        if let Ok(owner) = GetClipboardOwner() {
            let mut process = 0;
            GetWindowThreadProcessId(owner, Some(&mut process));
            if process != game.process {
                return None;
            }
        }
        let mut tries = 1;
        while OpenClipboard(Some(window)).is_err() {
            if tries == TRIES {
                return None;
            }
            tries += 1;
            std::thread::sleep(TRY_AGAIN);
        }
        // Changed again meanwhile: what is there now was not checked, and comes with news of its own.
        let found = if GetClipboardSequenceNumber() == change { short_text() } else { None };
        let _ = CloseClipboard();
        parse(&found?)
    }

    /// The clipboard's text if it is short, while it is open. Reads no more than the first `LONGEST` + 1 characters.
    unsafe fn short_text() -> Option<String> {
        let memory = HGLOBAL(GetClipboardData(CF_UNICODETEXT).ok()?.0);
        let start = GlobalLock(memory).cast::<u16>();
        if start.is_null() {
            return None;
        }
        let units = (GlobalSize(memory) / 2).min(LONGEST + 1);
        let text = std::slice::from_raw_parts(start, units);
        let found = text.iter().position(|c| *c == 0).and_then(|end| String::from_utf16(&text[..end]).ok());
        let _ = GlobalUnlock(memory);
        found
    }
}

#[cfg(not(windows))]
pub struct Watch;

#[cfg(not(windows))]
pub fn watch(
    _: impl Fn() -> Option<crate::game_window::GameWindow> + Send + 'static,
    _: impl Fn(Seen) + Send + 'static,
) -> Result<Watch, String> {
    Err("Only on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_games_line() {
        let line = "Coordinates: x:12345678901.123456 y:-2345678901.654321 z:-765432.000001";
        let found = Some([12_345_678_901.123_456, -2_345_678_901.654_321, -765_432.000_001]);
        assert_eq!(parse(line), found);
        assert_eq!(parse(&format!("{line}\n")), found);
        assert_eq!(parse(&format!("{line}\r\n")), found);
        assert_eq!(parse("Coordinates: x:0.000000 y:-0.000000 z:7.500000"), Some([0.0, 0.0, 7.5]));
    }

    #[test]
    fn refuses_everything_else() {
        let good = "Coordinates: x:1.000000 y:2.000000 z:3.000000";
        assert!(parse(good).is_some());
        for bad in [
            "", " ", "hello", "Coordinates:", "Coordinates: ", "Coordinates: x: y: z:",
            "coordinates: x:1.000000 y:2.000000 z:3.000000",
            " Coordinates: x:1.000000 y:2.000000 z:3.000000",
            "Coordinates: x:1.000000 y:2.000000 z:3.000000 ",
            "Coordinates: x:1.000000 y:2.000000 z:3.000000\n\n",
            "Coordinates: x:1.000000 y:2.000000 z:3.000000\npassword",
            "My Coordinates: x:1.000000 y:2.000000 z:3.000000",
            "Coordinates: x:1.000000 y:2.000000 z:3.000000 w:4.000000",
            "Coordinates: x:1.000000 y:2.000000",
            "Coordinates: x:1.000000  y:2.000000 z:3.000000",
            "Coordinates: x:1.000000\ty:2.000000\tz:3.000000",
            "Coordinates: y:1.000000 x:2.000000 z:3.000000",
            "Coordinates: x:1.000000, y:2.000000, z:3.000000",
            "Coordinates: x:1,000000 y:2,000000 z:3,000000",
            "Coordinates: x:1 y:2 z:3",
            "Coordinates: x:1.0 y:2.0 z:3.0",
            "Coordinates: x:1.0000000 y:2.000000 z:3.000000",
            "Coordinates: x:.000000 y:2.000000 z:3.000000",
            "Coordinates: x:+1.000000 y:2.000000 z:3.000000",
            "Coordinates: x:--1.000000 y:2.000000 z:3.000000",
            "Coordinates: x:-.000000 y:2.000000 z:3.000000",
            "Coordinates: x:01.000000 y:2.000000 z:3.000000",
            "Coordinates: x:1e5.000000 y:2.000000 z:3.000000",
            "Coordinates: x:1.0000e5 y:2.000000 z:3.000000",
            "Coordinates: x:nan y:2.000000 z:3.000000",
            "Coordinates: x:inf y:2.000000 z:3.000000",
            "Coordinates: x:1.000.000 y:2.000000 z:3.000000",
            "Coordinates: x:1 000.000000 y:2.000000 z:3.000000",
            "Coordinates: x:1000000000001.000000 y:2.000000 z:3.000000",
            "Coordinates: x:99999999999999999999999999999999.000000 y:2.000000 z:3.000000",
            "Coordinates: x:\u{0661}.000000 y:2.000000 z:3.000000",
        ] {
            assert_eq!(parse(bad), None, "{bad:?}");
        }
        assert_eq!(parse(&format!("{good}{}", " ".repeat(200))), None);
        assert_eq!(parse(&"9".repeat(100_000)), None);
    }
}

/// The watcher against a real clipboard: not the player's, but that of a window station of the test's own. The
/// test runs itself again as another process for it, as a process has only one window station.
#[cfg(all(test, windows))]
mod clipboard_tests {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::Duration;

    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    use windows::Win32::System::StationsAndDesktops::{
        CreateDesktopW, CreateWindowStationW, SetProcessWindowStation, SetThreadDesktop, DESKTOP_CONTROL_FLAGS,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, PeekMessageW, RegisterClassW, HWND_MESSAGE, MSG, PM_REMOVE,
        WINDOW_EX_STYLE, WINDOW_STYLE, WM_RENDERFORMAT, WNDCLASSW,
    };

    use super::*;
    use crate::game_window::GameWindow;

    const CHILD: &str = "PLACES_CLIPBOARD_TEST";
    const GENERIC_ALL: u32 = 0x1000_0000;
    const CF_UNICODETEXT: u32 = 13;
    /// How often somebody asked for the text that was only promised: nobody can read it without this.
    static ASKED: AtomicU32 = AtomicU32::new(0);
    static PROMISED: Mutex<String> = Mutex::new(String::new());

    unsafe fn memory(text: &str) -> HANDLE {
        let units: Vec<u16> = text.encode_utf16().chain([0]).collect();
        let memory = GlobalAlloc(GMEM_MOVEABLE, units.len() * 2).unwrap();
        std::ptr::copy_nonoverlapping(units.as_ptr(), GlobalLock(memory).cast(), units.len());
        let _ = GlobalUnlock(memory);
        HANDLE(memory.0)
    }

    unsafe extern "system" fn procedure(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        if message == WM_RENDERFORMAT {
            ASKED.fetch_add(1, Ordering::SeqCst);
            let _ = SetClipboardData(w.0 as u32, Some(memory(&PROMISED.lock().unwrap())));
            return LRESULT(0);
        }
        DefWindowProcW(window, message, w, l)
    }

    /// Puts `text` in the clipboard, as a promise if a window owns it, and gives the watcher time.
    unsafe fn copy(owner: Option<HWND>, text: &str, mark: Option<PCWSTR>) {
        *PROMISED.lock().unwrap() = text.into();
        ASKED.store(0, Ordering::SeqCst);
        OpenClipboard(owner).unwrap();
        EmptyClipboard().unwrap();
        // A promise gives no handle, which the crate reports as an error.
        let _ = SetClipboardData(CF_UNICODETEXT, owner.is_none().then(|| memory(text)));
        if let Some(mark) = mark {
            SetClipboardData(RegisterClipboardFormatW(mark), Some(memory("1"))).unwrap();
        }
        CloseClipboard().unwrap();
        for _ in 0..30 {
            let mut message = MSG::default();
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&message);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn reads_only_what_the_game_copies() {
        if std::env::var_os(CHILD).is_none() {
            let run = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "showlocation::clipboard_tests::reads_only_what_the_game_copies", "--nocapture"])
                .env(CHILD, "1")
                .output()
                .unwrap();
            let said = String::from_utf8_lossy(&run.stdout);
            assert!(run.status.success() && said.contains("all clipboard cases ran"), "{said}{}", String::from_utf8_lossy(&run.stderr));
            return;
        }
        // SAFETY: this process has nothing but this test, and the window belongs to this thread.
        unsafe {
            let station = CreateWindowStationW(PCWSTR::null(), 0, GENERIC_ALL, None).unwrap();
            SetProcessWindowStation(station).unwrap();
            let desktop = CreateDesktopW(w!("Default"), PCWSTR::null(), None, DESKTOP_CONTROL_FLAGS(0), GENERIC_ALL, None).unwrap();
            SetThreadDesktop(desktop).unwrap();
            let class = WNDCLASSW { lpfnWndProc: Some(procedure), lpszClassName: w!("stand-in game"), ..Default::default() };
            assert_ne!(RegisterClassW(&class), 0);
            let window = CreateWindowExW(
                WINDOW_EX_STYLE(0), w!("stand-in game"), w!(""), WINDOW_STYLE(0), 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None,
            ).unwrap();
            cases(window);
        }
        println!("all clipboard cases ran");
    }

    unsafe fn cases(window: HWND) {
        let line = "Coordinates: x:1.000000 y:-2.000000 z:3.000000";
        let own = GameWindow { handle: 0, process: std::process::id() };
        let front = Arc::new(Mutex::new(Some(own)));
        let (sent, seen) = mpsc::channel();
        copy(None, line, None); // From before the watcher started: not its business.
        let watch = {
            let front = Arc::clone(&front);
            watch(move || *front.lock().unwrap(), move |s| sent.send(s).unwrap()).unwrap()
        };
        std::thread::sleep(Duration::from_millis(50));
        assert!(seen.try_recv().is_err(), "read what was there before");

        let before = crate::game_log::now_unix_ms();
        copy(Some(window), line, None);
        let got = seen.try_recv().expect("the game's line did not arrive");
        assert_eq!((got.x, got.y, got.z), (1.0, -2.0, 3.0));
        assert!((-30..150).contains(&(got.at_unix_ms - before)), "{} ms off", got.at_unix_ms - before);
        assert_eq!(ASKED.load(Ordering::SeqCst), 1);
        assert!(seen.try_recv().is_err(), "sent twice");
        copy(None, line, None); // No owner: the game may open the clipboard without naming a window.
        assert!(seen.try_recv().is_ok());
        copy(Some(window), line, None); // The same line again is a new reading.
        assert!(seen.try_recv().is_ok());

        // Refused before the text was asked for, so it was never read.
        for mark in [
            w!("ExcludeClipboardContentFromMonitorProcessing"), w!("Clipboard Viewer Ignore"),
            w!("CanIncludeInClipboardHistory"), w!("CanUploadToCloudClipboard"),
        ] {
            copy(Some(window), line, Some(mark));
            assert!(seen.try_recv().is_err() && ASKED.load(Ordering::SeqCst) == 0, "a mark was not respected");
        }
        *front.lock().unwrap() = None;
        copy(Some(window), line, None);
        assert!(seen.try_recv().is_err() && ASKED.load(Ordering::SeqCst) == 0, "read with the game not in front");
        *front.lock().unwrap() = Some(GameWindow { process: own.process + 1, ..own });
        copy(Some(window), line, None);
        assert!(seen.try_recv().is_err() && ASKED.load(Ordering::SeqCst) == 0, "read what another program copied");
        *front.lock().unwrap() = Some(own);

        for other in ["hunter2", "", "Coordinates: x:1.0 y:2.0 z:3.0", &"x".repeat(5000), &format!("{line}{}", " ".repeat(500))] {
            copy(Some(window), other, None);
            assert!(seen.try_recv().is_err(), "sent something else");
        }
        copy(Some(window), line, None);
        assert!(seen.try_recv().is_ok(), "stopped working after refusals");
        drop(watch);
        copy(Some(window), line, None);
        assert!(seen.try_recv().is_err() && ASKED.load(Ordering::SeqCst) == 0, "read after it was stopped");
    }
}
