//! Whether the readers may look at the game now. The clipboard (`showlocation.rs`) is read only while the game's window
//! is in front. The screen (`screen_position.rs`, `screen_signature.rs`) also while the deck itself is: a player who opens
//! the deck's window to see where they are has just taken the game out of front.
//!
//! The game's process is never opened: Windows' lists of running programs and of windows tell which are the game's.

/// The game's program. The launcher has a name of its own, so it does not count.
const GAME_PROGRAM: &str = "StarCitizen.exe";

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
    front().filter(|front| is_game(front.process))
}

/// The game's window, if it or the deck is in front, and it is not minimized.
#[cfg(all(windows, feature = "screen-position"))]
pub fn in_front_or_beside_the_deck() -> Option<GameWindow> {
    let front = front()?;
    if front.process == std::process::id() { largest_window(is_game) } else { Some(front).filter(|front| is_game(front.process)) }
}

#[cfg(windows)]
fn is_game(process: u32) -> bool {
    program_of(process).is_some_and(|name| name.eq_ignore_ascii_case(GAME_PROGRAM))
}

/// The window in front, of whatever program.
#[cfg(windows)]
fn front() -> Option<GameWindow> {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let mut process = 0;
    // SAFETY: plain calls; `process` outlives the call that writes it.
    let window = unsafe {
        let window = GetForegroundWindow();
        GetWindowThreadProcessId(window, Some(&mut process));
        window
    };
    (process != 0).then_some(GameWindow { handle: window.0 as isize, process })
}

/// The largest window that can be seen of the programs that `wanted` picks by their process id: a game may have small
/// ones of its own beside it. A minimized one can't be seen.
#[cfg(all(windows, feature = "screen-position"))]
fn largest_window(wanted: impl Fn(u32) -> bool) -> Option<GameWindow> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClientRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible};
    unsafe extern "system" fn note(window: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the vector below, which outlives the call of EnumWindows and is used by nothing else meanwhile.
        let list = unsafe { &mut *(list.0 as *mut Vec<(i64, GameWindow)>) };
        let (mut process, mut inside) = (0, RECT::default());
        // SAFETY: plain calls; both values outlive the calls that write them.
        unsafe {
            if IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool() && GetClientRect(window, &mut inside).is_ok() {
                GetWindowThreadProcessId(window, Some(&mut process));
            }
        }
        let area = i64::from(inside.right) * i64::from(inside.bottom);
        if process != 0 && area > 0 {
            list.push((area, GameWindow { handle: window.0 as isize, process }));
        }
        true.into()
    }
    let mut list: Vec<(i64, GameWindow)> = Vec::new();
    // SAFETY: `note` is called only during this call, with the pointer to `list`.
    unsafe { EnumWindows(Some(note), LPARAM(&raw mut list as isize)) }.ok()?;
    list.sort_unstable_by_key(|(area, _)| std::cmp::Reverse(*area));
    // The largest first, so that few programs have to be looked up by name.
    let mut others = Vec::new();
    list.into_iter().map(|(_, window)| window).find(|window| {
        let is = !others.contains(&window.process) && wanted(window.process);
        if !is {
            others.push(window.process);
        }
        is
    })
}

/// The file name of a running program, from Windows' list of them.
#[cfg(windows)]
fn program_of(process: u32) -> Option<String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
    // SAFETY: `entry` has its size set, as the calls ask, and the snapshot is closed once.
    unsafe {
        let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut more = Process32FirstW(list, &mut entry).is_ok();
        while more && entry.th32ProcessID != process {
            more = Process32NextW(list, &mut entry).is_ok();
        }
        let _ = CloseHandle(list);
        more.then(|| {
            let end = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            String::from_utf16_lossy(&entry.szExeFile[..end])
        })
    }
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
        use crate::screen_position::{start, Reading};
        let game = largest_window(is_game).expect("the game's window");
        assert!(is_game(game.process));
        println!("in front: {}", in_front() == Some(game));
        let (sent, got) = std::sync::mpsc::channel();
        let reader = start(move || largest_window(is_game), move |r| { let _ = sent.send(r); }).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(20));
        drop(reader);
        let (read, not): (Vec<_>, Vec<_>) = got.try_iter().partition(|r| matches!(r, Reading::Read { .. }));
        println!("{} read, {} not: {not:?}", read.len(), not.len());
        assert!(!read.is_empty());
    }

    #[test]
    fn names_a_running_program() {
        let own = std::env::current_exe().unwrap();
        let name = own.file_name().unwrap().to_string_lossy().into_owned();
        assert!(program_of(std::process::id()).is_some_and(|found| found.eq_ignore_ascii_case(&name)));
        assert_eq!(program_of(u32::MAX), None);
    }
}
