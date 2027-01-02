//! Whether the readers may look at the game now. The clipboard (`showlocation.rs`) is read only while the game's window
//! is in front. The screen (`screen_position.rs`, `screen_signature.rs`) also while the deck itself is: a player who opens
//! the deck's window to see where they are has just taken the game out of front.
//!
//! The game's process is never opened: Windows' lists of running programs and of windows tell which are the game's.
//! The list of programs takes long to get, so it is kept for a few seconds (`Programs`). Who a window belongs to is asked
//! at every look.

#[cfg(windows)]
use std::sync::{Mutex, MutexGuard, PoisonError};
#[cfg(windows)]
use std::time::{Duration, Instant};

/// The game's program. The launcher has a name of its own, so it does not count.
const GAME_PROGRAM: &str = "StarCitizen.exe";

/// How long a list of the running programs is used.
#[cfg(windows)]
const KEPT: Duration = Duration::from_secs(5);

/// The game's window, while it may be read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GameWindow {
    /// The window's handle, as a number so that it can go to another thread.
    #[cfg_attr(not(feature = "screen-position"), allow(dead_code))]
    pub handle: isize,
    pub process: u32,
}

/// The game's window, if it is in front.
#[cfg(windows)]
pub fn in_front() -> Option<GameWindow> {
    first_of_the_game(&[front()?])
}

/// The game's window, if it or the deck is in front, and it is not minimized.
#[cfg(all(windows, feature = "screen-position"))]
pub fn in_front_or_beside_the_deck() -> Option<GameWindow> {
    let front = front()?;
    if front.process == std::process::id() { first_of_the_game(&seen_windows()) } else { first_of_the_game(&[front]) }
}

/// A window and whom it belongs to, as Windows says at this look.
#[cfg(windows)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Window {
    handle: isize,
    thread: u32,
    process: u32,
}

/// The last list of the running programs, and which windows it showed to be the game's.
///
/// Windows gives the numbers of processes, threads and windows to others once they are free. So a yes counts only for a
/// window that was there before the list was read, and only while its handle, thread and process are all the same. Any other
/// window of the game's process needs a new list, and so does a program that is not in the list, as it began later.
#[cfg(windows)]
struct Programs {
    listed: Option<Instant>,
    running: Vec<u32>,
    games: Vec<u32>,
    windows: Vec<Window>,
}

#[cfg(windows)]
impl Programs {
    const NONE: Self = Self { listed: None, running: Vec::new(), games: Vec::new(), windows: Vec::new() };

    /// Whether the window is the game's. None if only a new list can tell.
    fn is_game(&self, window: &Window, now: Instant) -> Option<bool> {
        if self.listed.is_none_or(|listed| now.duration_since(listed) >= KEPT) || !self.running.contains(&window.process) {
            None
        } else if self.games.contains(&window.process) {
            self.windows.contains(window).then_some(true)
        } else {
            Some(false)
        }
    }

    /// The first of these windows that is the game's. `list` reads the list of programs, at most once.
    fn first(known: &Mutex<Self>, windows: &[Window], now: Instant, list: impl FnOnce() -> Option<Vec<(u32, bool)>>) -> Option<Window> {
        let lock = || -> MutexGuard<'_, Self> { known.lock().unwrap_or_else(PoisonError::into_inner) };
        let last = lock();
        let mut answers = windows.iter().map(|window| last.is_game(window, now).map(|is| (is, *window)));
        // Up to the first yes, or the first that only a new list can tell.
        match answers.find(|answer| answer.is_none_or(|(is, _)| is)) {
            None => return None,
            Some(Some((_, window))) => return Some(window),
            Some(None) => drop(last), // Nobody waits while the list is read.
        }
        let listed = list()?;
        let games: Vec<u32> = listed.iter().filter(|(_, is)| *is).map(|(process, _)| *process).collect();
        let windows: Vec<Window> = windows.iter().filter(|window| games.contains(&window.process)).copied().collect();
        let first = windows.first().copied();
        *lock() = Self { listed: Some(now), running: listed.into_iter().map(|(process, _)| process).collect(), games, windows };
        first
    }
}

#[cfg(windows)]
fn first_of_the_game(windows: &[Window]) -> Option<GameWindow> {
    static KNOWN: Mutex<Programs> = Mutex::new(Programs::NONE);
    Programs::first(&KNOWN, windows, Instant::now(), programs).map(|Window { handle, process, .. }| GameWindow { handle, process })
}

/// The window in front, of whatever program.
#[cfg(windows)]
fn front() -> Option<Window> {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    // SAFETY: a plain call.
    belongs(unsafe { GetForegroundWindow() })
}

/// None if the window is gone.
#[cfg(windows)]
fn belongs(window: windows::Win32::Foundation::HWND) -> Option<Window> {
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    let mut process = 0;
    // SAFETY: a plain call; `process` outlives it.
    let thread = unsafe { GetWindowThreadProcessId(window, Some(&mut process)) };
    (thread != 0 && process != 0).then_some(Window { handle: window.0 as isize, thread, process })
}

/// All windows that can be seen, the largest first: a game may have small ones of its own beside it. A minimized one can't
/// be seen.
#[cfg(all(windows, feature = "screen-position"))]
fn seen_windows() -> Vec<Window> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClientRect, IsIconic, IsWindowVisible};
    unsafe extern "system" fn note(window: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the vector below, which outlives the call of EnumWindows and is used by nothing else meanwhile.
        let list = unsafe { &mut *(list.0 as *mut Vec<(i64, Window)>) };
        let mut inside = RECT::default();
        // SAFETY: plain calls; `inside` outlives the call that writes it.
        let seen = unsafe { IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool() && GetClientRect(window, &mut inside).is_ok() };
        let area = i64::from(inside.right) * i64::from(inside.bottom);
        if seen && area > 0 {
            list.extend(belongs(window).map(|window| (area, window)));
        }
        true.into()
    }
    let mut list: Vec<(i64, Window)> = Vec::new();
    // SAFETY: `note` is called only during this call, with the pointer to `list`.
    if unsafe { EnumWindows(Some(note), LPARAM(&raw mut list as isize)) }.is_err() {
        return Vec::new();
    }
    list.sort_unstable_by_key(|(area, _)| std::cmp::Reverse(*area));
    list.into_iter().map(|(_, window)| window).collect()
}

/// The running programs by their process ids, from Windows' list, and whether each is the game.
#[cfg(windows)]
fn programs() -> Option<Vec<(u32, bool)>> {
    programs_called(GAME_PROGRAM)
}

#[cfg(windows)]
fn programs_called(name: &str) -> Option<Vec<(u32, bool)>> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
    let mut running = Vec::new();
    // SAFETY: `entry` has its size set, as the calls ask, and the snapshot is closed once.
    unsafe {
        let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut more = Process32FirstW(list, &mut entry).is_ok();
        while more {
            let end = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            running.push((entry.th32ProcessID, String::from_utf16_lossy(&entry.szExeFile[..end]).eq_ignore_ascii_case(name)));
            more = Process32NextW(list, &mut entry).is_ok();
        }
        let _ = CloseHandle(list);
    }
    Some(running)
}

#[cfg(not(windows))]
pub fn in_front() -> Option<GameWindow> {
    None
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// Prints only how often a position could be read, never one.
    #[cfg(feature = "screen-position")]
    #[test]
    #[ignore = "needs the running game with r_DisplayInfo 1, whatever window is in front"]
    fn reads_the_running_game_behind_other_windows() {
        use crate::screen_position::{start, Need, Reading};
        let game = first_of_the_game(&seen_windows()).expect("the game's window");
        println!("in front: {}", in_front() == Some(game));
        let (sent, got) = std::sync::mpsc::channel();
        let reader = start(Need::Live, || first_of_the_game(&seen_windows()), move |r| { let _ = sent.send(r); }).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(20));
        drop(reader);
        let (read, not): (Vec<_>, Vec<_>) = got.try_iter().partition(|r| matches!(r, Reading::Read { .. }));
        println!("{} read, {} not: {not:?}", read.len(), not.len());
        assert!(!read.is_empty());
    }

    #[test]
    fn names_a_running_program() {
        let own = std::env::current_exe().unwrap();
        let listed = programs_called(&own.file_name().unwrap().to_string_lossy().to_uppercase()).unwrap();
        assert!(listed.contains(&(std::process::id(), true)));
        assert!(listed.iter().any(|(_, is)| !is));
    }

    /// The programs by their process ids and whether each is the game, and how often they were listed.
    struct Running {
        known: Mutex<Programs>,
        programs: Vec<(u32, bool)>,
        lists: u32,
        begun: Instant,
    }

    impl Running {
        fn new(programs: &[(u32, bool)]) -> Self {
            Self { known: Mutex::new(Programs::NONE), programs: programs.to_vec(), lists: 0, begun: Instant::now() }
        }
        fn first(&mut self, at_ms: u64, windows: &[Window]) -> Option<Window> {
            let now = self.begun + Duration::from_millis(at_ms);
            Programs::first(&self.known, windows, now, || {
                self.lists += 1;
                Some(self.programs.clone())
            })
        }
    }

    const fn window(handle: isize, thread: u32, process: u32) -> Window {
        Window { handle, thread, process }
    }
    const GAME: Window = window(1, 11, 100);
    const OTHER: Window = window(2, 22, 200);

    #[test]
    fn one_list_serves_many_looks() {
        let mut running = Running::new(&[(100, true), (200, false), (300, false)]);
        for at in 0..50 {
            assert_eq!(running.first(at * 99, &[OTHER, window(3, 33, 300), GAME]), Some(GAME));
            assert_eq!(running.first(at * 99, &[OTHER]), None);
            assert_eq!(running.first(at * 99, &[GAME]), Some(GAME));
            assert_eq!(running.first(at * 99, &[]), None);
        }
        assert_eq!(running.lists, 1);
        assert_eq!(running.first(5000, &[GAME]), Some(GAME));
        assert_eq!(running.lists, 2);
        // The list can't be read.
        let now = running.begun + Duration::from_secs(20);
        assert_eq!(Programs::first(&running.known, &[GAME], now, || None), None);
    }

    #[test]
    fn a_game_that_starts_is_noticed_at_once() {
        let mut running = Running::new(&[(200, false)]);
        assert_eq!(running.first(0, &[OTHER]), None);
        running.programs.push((100, true));
        assert_eq!(running.first(1, &[OTHER]), None);
        assert_eq!(running.first(2, &[OTHER, GAME]), Some(GAME));
        assert_eq!(running.lists, 2);
        // It gets another window, as when it changes to full screen.
        let larger = window(4, 11, 100);
        assert_eq!(running.first(3, &[larger, GAME]), Some(larger));
        assert_eq!(running.first(4, &[larger]), Some(larger));
        assert_eq!(running.lists, 3);
    }

    /// The game ends, and another program gets its numbers.
    #[test]
    fn numbers_used_again_give_no_other_window() {
        for same in [window(9, 99, 100), window(1, 99, 100), window(9, 11, 100), window(1, 11, 500), window(1, 11, 200)] {
            let mut running = Running::new(&[(100, true), (200, false)]);
            assert_eq!(running.first(0, &[GAME]), Some(GAME));
            running.programs = vec![(100, false), (200, false), (500, false)];
            assert_eq!(running.first(1, &[same]), None, "{same:?}");
            assert_eq!(running.first(2, &[same]), None, "{same:?}");
            assert!(running.lists <= 2);
        }
        // And the game gets the number of a program that ended: noticed with the next list.
        let mut running = Running::new(&[(100, false)]);
        assert_eq!(running.first(0, &[GAME]), None);
        running.programs = vec![(100, true)];
        assert_eq!(running.first(4999, &[GAME]), None);
        assert_eq!(running.first(5000, &[GAME]), Some(GAME));
    }

    /// The window in front may be any program's, and may change at any time. So only what always holds is checked.
    #[cfg(feature = "screen-position")]
    #[test]
    fn looks_at_the_windows_of_this_pc() {
        assert!(seen_windows().iter().all(|window| window.handle != 0 && window.thread != 0 && window.process != 0));
        let (one, two) = (in_front(), in_front_or_beside_the_deck());
        assert!(one.is_none_or(|game| game.process != std::process::id()) && two.is_none_or(|game| game.process != std::process::id()));
    }
}
