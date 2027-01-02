//! One deck at a time. Two would share their saved data, and the last to save would undo what the other changed.
//! A second start brings the open deck to the front and ends.
//!
//! The first deck owns a named event of Windows, which goes when the deck ends, also after a crash. The name comes
//! from the data folder: a deck with another one, as in a test, does not count.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use windows::core::{w, HSTRING};
use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, HANDLE, HWND, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE};
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, IsIconic, MessageBoxW, SetForegroundWindow, ShowWindowAsync, ASFW_ANY, MB_ICONINFORMATION, SW_RESTORE,
};

/// The deck that was started first. Dropped, the next start is a first one again.
pub struct First {
    event: Option<Arc<Event>>,
    ended: Arc<AtomicBool>,
}

/// Closed when nobody uses it any more.
struct Event(HANDLE);
// SAFETY: a handle of an event may be used from any thread, by several at once.
unsafe impl Send for Event {}
unsafe impl Sync for Event {}

impl Drop for Event {
    fn drop(&mut self) {
        // SAFETY: the handle is this one's own, and closed only here.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// `None`: another deck is open, and has been asked to come to the front.
pub fn claim() -> Option<First> {
    let local = std::env::var_os("LOCALAPPDATA").unwrap_or_default();
    let folder = std::fs::canonicalize(&local).unwrap_or_else(|_| local.into());
    claim_as(&name_for(&folder.to_string_lossy()))
}

/// The same for every version of the deck, so not the standard library's hash, which may change. FNV-1a.
fn name_for(folder: &str) -> String {
    let hash = folder.to_lowercase().bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3));
    format!("Local\\PedestrianFlightDeck-{hash:016x}")
}

fn claim_as(name: &str) -> Option<First> {
    // SAFETY: the name outlives the call, and each handle goes into an `Event`, which closes it.
    unsafe {
        let made = CreateEventW(None, false, false, &HSTRING::from(name));
        let error = GetLastError();
        match made {
            Ok(event) if error == ERROR_ALREADY_EXISTS => {
                let event = Event(event);
                // Windows lets only the program that the player just used bring a window forward: this one passes that on.
                let _ = AllowSetForegroundWindow(ASFW_ANY);
                let _ = SetEvent(event.0);
                None
            }
            Ok(event) => Some(First { event: Some(Arc::new(Event(event))), ended: Arc::default() }),
            // One that runs as administrator can't be asked.
            Err(error) if error.code() == ERROR_ACCESS_DENIED.to_hresult() => {
                MessageBoxW(None, w!("Pedestrian Flight Deck is already open."), w!("Pedestrian Flight Deck"), MB_ICONINFORMATION);
                None
            }
            // Not known: better two decks than none.
            Err(_) => Some(First { event: None, ended: Arc::default() }),
        }
    }
}

impl First {
    /// Calls `show` for each further start, also for one since `claim`.
    pub fn watch(&self, show: impl Fn() + Send + 'static) {
        let Some(event) = self.event.clone() else { return };
        let ended = self.ended.clone();
        std::thread::spawn(move || {
            // SAFETY: this thread's share of the event keeps the handle open.
            while unsafe { WaitForSingleObject(event.0, INFINITE) } == WAIT_OBJECT_0 && !ended.load(Ordering::SeqCst) {
                show();
            }
        });
    }
}

impl Drop for First {
    /// Does not wait for the thread: `show` may be waiting for the thread that drops this.
    fn drop(&mut self) {
        self.ended.store(true, Ordering::SeqCst);
        if let Some(event) = &self.event {
            // SAFETY: open as long as `self` has its share.
            let _ = unsafe { SetEvent(event.0) };
        }
    }
}

/// Brings the deck's window to the front. Not by the way tao does it, which presses Alt: the game could get that key.
pub fn to_front(window: isize) {
    let window = HWND(window as *mut _);
    // SAFETY: plain calls, which refuse a window that is gone.
    unsafe {
        if IsIconic(window).as_bool() {
            let _ = ShowWindowAsync(window, SW_RESTORE);
        }
        let _ = SetForegroundWindow(window);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;
    use std::time::Duration;

    #[test]
    fn a_second_start_asks_the_first() {
        let name = format!("Local\\PedestrianFlightDeck-test-{}", std::process::id());
        let first = claim_as(&name).expect("nobody is there yet");
        assert!(claim_as(&name).is_none(), "one before the window is there");
        let (tell, told) = channel();
        first.watch(move || tell.send(()).unwrap());
        told.recv_timeout(Duration::from_secs(5)).expect("the early one is not lost");
        assert!(claim_as(&name).is_none());
        told.recv_timeout(Duration::from_secs(5)).expect("asked again");
        assert!(told.recv_timeout(Duration::from_millis(100)).is_err(), "once each");
        drop(first);
        let gone = (0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(20)); // The thread ends by itself.
            claim_as(&name).is_some()
        });
        assert!(gone, "the first is gone");
    }

    #[test]
    fn the_name_goes_by_the_folder() {
        assert_eq!(name_for("C:\\Users\\Someone\\AppData\\Local"), name_for("c:\\users\\someone\\appdata\\local"));
        assert_ne!(name_for("C:\\Users\\Someone\\AppData\\Local"), name_for("D:\\test"));
        assert_eq!(name_for(""), "Local\\PedestrianFlightDeck-cbf29ce484222325");
    }
}
