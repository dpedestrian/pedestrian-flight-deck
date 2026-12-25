//! The app was called SC MFD Deck before 0.2.0, with its data in %LOCALAPPDATA%\local.sc-mfd-deck.
//! On the first start under the new name, before the window opens, this brings the player's data
//! across: the art and recordings folders move (instant on the same drive), and the saved settings,
//! actions, contracts and incidents (the WebView's Local Storage, a few KB) are copied. The rest of
//! the old WebView folder is caches, which the WebView makes again.
//!
//! Nothing already in the new folder is replaced. A marker file records that the move is done; if
//! any step fails, there is no marker and the next start tries the rest again.

use std::fs;
use std::io;
use std::path::Path;

/// The app's identifier, as in tauri.conf.json: its data folder's name.
pub const IDENTIFIER: &str = "io.github.dpedestrian.pedestrian-flight-deck";
const OLD_FOLDER: &str = "local.sc-mfd-deck";
const MARKER: &str = "moved-from-sc-mfd-deck.txt";
const MOVED: [&str; 2] = ["art", "recordings"];
const COPIED: &str = "EBWebView/Default/Local Storage";
/// Where the copy is made before it is renamed into place, so a half-done copy is never taken for
/// the player's settings.
const PARTIAL: &str = "EBWebView/Default/Local Storage.partial";

/// Brings the old data across if there is any. Never stops the app from starting.
pub fn run() {
    let Some(local) = std::env::var_os("LOCALAPPDATA") else { return };
    if let Err(error) = migrate(Path::new(&local)) {
        eprintln!("could not bring the data across from SC MFD Deck: {error}");
    }
}

/// Moves and copies the old data in `local` (the local app data folder). Returns whether it did.
fn migrate(local: &Path) -> io::Result<bool> {
    let old = local.join(OLD_FOLDER);
    let new = local.join(IDENTIFIER);
    if !old.is_dir() || new.join(MARKER).exists() {
        return Ok(false);
    }
    fs::create_dir_all(&new)?;
    for name in MOVED {
        let from = old.join(name);
        if is_real_folder(&from) {
            move_into(&from, &new.join(name))?;
        }
    }
    let (from, to) = (old.join(COPIED), new.join(COPIED));
    if is_real_folder(&from) && !exists(&to) {
        copy_whole(&from, &to, &new.join(PARTIAL))?;
    }
    fs::write(
        new.join(MARKER),
        format!("Pedestrian Flight Deck brought its data across from {} (SC MFD Deck).\n", old.display()),
    )?;
    Ok(true)
}

/// Copies a folder to `to` by way of `partial`, renamed into place only once the copy is complete.
/// A partial folder left by an earlier start that stopped half-way is removed first; if this copy
/// fails, its partial folder is removed too and the error returned, so no marker is written and the
/// next start tries again.
fn copy_whole(from: &Path, to: &Path, partial: &Path) -> io::Result<()> {
    if exists(partial) {
        fs::remove_dir_all(partial)?;
    }
    let copied = copy_folder(from, partial).and_then(|()| fs::rename(partial, to));
    if copied.is_err() {
        let _ = fs::remove_dir_all(partial);
    }
    copied
}

/// Whether something is at `path`, a link included (even one that leads nowhere).
fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// Whether `path` is a folder itself, not a link or junction to one. Rust reports a junction as a
/// link, so neither is followed: a link could lead anywhere on the PC.
fn is_real_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// Moves a file or folder to `to`. If a folder is there already (the app makes its art folder, with
/// a guide and examples, at every start), what's inside moves in, one by one; a file the new place
/// already has stays as it is in both places. Links and junctions stay where they are, so nothing
/// outside the old folder is moved.
fn move_into(from: &Path, to: &Path) -> io::Result<()> {
    let Ok(meta) = fs::symlink_metadata(from) else { return Ok(()) };
    if meta.file_type().is_symlink() {
        return Ok(());
    }
    if !exists(to) {
        return fs::rename(from, to);
    }
    if meta.is_dir() && is_real_folder(to) {
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            move_into(&entry.path(), &to.join(entry.file_name()))?;
        }
        let _ = fs::remove_dir(from); // only if nothing was left behind
    }
    Ok(())
}

/// Copies a folder and everything in it. Links and junctions are skipped: `DirEntry::file_type`
/// does not follow them, and reports a junction as a link.
fn copy_folder(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let target = to.join(entry.file_name());
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            copy_folder(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> std::path::PathBuf {
        let folder = std::env::temp_dir().join(format!("pfd-migrate-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        folder
    }

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn identifier_matches_the_config() {
        let config = include_str!("../tauri.conf.json");
        assert!(config.contains(&format!("\"identifier\": \"{IDENTIFIER}\"")));
    }

    #[test]
    fn brings_the_data_across_once() {
        let local = folder("once");
        let old = local.join(OLD_FOLDER);
        let new = local.join(IDENTIFIER);
        write(&old.join("art/ships/aurora.svg"), "<svg/>");
        write(&old.join("recordings/1.jsonl"), "{}");
        write(&old.join("EBWebView/Default/Local Storage/leveldb/000003.log"), "settings");
        write(&old.join("EBWebView/Default/Code Cache/js/x"), "cache");
        write(&new.join("art/examples/example.svg"), "new example"); // made by the new app
        write(&old.join("art/examples/example.svg"), "old example");

        assert!(migrate(&local).unwrap());
        assert_eq!(fs::read_to_string(new.join("art/ships/aurora.svg")).unwrap(), "<svg/>");
        assert_eq!(fs::read_to_string(new.join("recordings/1.jsonl")).unwrap(), "{}");
        assert_eq!(fs::read_to_string(new.join("EBWebView/Default/Local Storage/leveldb/000003.log")).unwrap(), "settings");
        assert!(!new.join("EBWebView/Default/Code Cache").exists());
        assert_eq!(fs::read_to_string(new.join("art/examples/example.svg")).unwrap(), "new example");
        assert!(old.join("art/examples/example.svg").exists() && !old.join("art/ships").exists());
        assert!(!old.join("recordings").exists());
        assert!(old.join("EBWebView/Default/Local Storage/leveldb/000003.log").exists());
        assert!(new.join(MARKER).exists());

        // Once done, a second start changes nothing, even if old data shows up again.
        write(&old.join("recordings/2.jsonl"), "{}");
        assert!(!migrate(&local).unwrap());
        assert!(!new.join("recordings/2.jsonl").exists());
        fs::remove_dir_all(&local).unwrap();
    }

    #[test]
    fn keeps_what_the_new_folder_has() {
        let local = folder("keeps");
        let old = local.join(OLD_FOLDER);
        let new = local.join(IDENTIFIER);
        write(&old.join("art/flight.png"), "old");
        write(&old.join("EBWebView/Default/Local Storage/leveldb/000003.log"), "old");
        write(&new.join("art/flight.png"), "new");
        write(&new.join("EBWebView/Default/Local Storage/leveldb/000003.log"), "new");

        assert!(migrate(&local).unwrap());
        assert_eq!(fs::read_to_string(new.join("art/flight.png")).unwrap(), "new");
        assert_eq!(fs::read_to_string(old.join("art/flight.png")).unwrap(), "old");
        assert_eq!(fs::read_to_string(new.join("EBWebView/Default/Local Storage/leveldb/000003.log")).unwrap(), "new");
        fs::remove_dir_all(&local).unwrap();
    }

    #[test]
    fn a_partial_copy_left_behind_is_cleaned_and_the_copy_still_lands() {
        let local = folder("partial");
        let old = local.join(OLD_FOLDER);
        let new = local.join(IDENTIFIER);
        write(&old.join("EBWebView/Default/Local Storage/leveldb/000003.log"), "settings");
        write(&new.join(PARTIAL).join("leveldb/stale.log"), "half a copy"); // from a start that stopped

        assert!(migrate(&local).unwrap());
        assert_eq!(fs::read_to_string(new.join("EBWebView/Default/Local Storage/leveldb/000003.log")).unwrap(), "settings");
        assert!(!new.join("EBWebView/Default/Local Storage/leveldb/stale.log").exists());
        assert!(!new.join(PARTIAL).exists());
        fs::remove_dir_all(&local).unwrap();
    }

    #[test]
    fn a_failed_copy_leaves_no_partial_folder() {
        let local = folder("failed");
        let from = local.join("from");
        write(&from.join("a.log"), "a");
        let to = local.join("to");
        write(&to.join("x"), "in the way"); // renaming onto a folder with files in it fails
        let partial = local.join("to.partial");
        assert!(copy_whole(&from, &to, &partial).is_err());
        assert!(!exists(&partial));
        assert_eq!(fs::read_to_string(to.join("x")).unwrap(), "in the way");
        fs::remove_dir_all(&local).unwrap();
    }

    /// Makes a link to a folder, or returns false if this PC does not allow it. On Windows, where a
    /// symbolic link needs developer mode or administrator rights, a junction is made instead
    /// (which anyone can make, and which Rust also reports as a link).
    fn link_folder(target: &Path, link: &Path) -> bool {
        // mklink takes a / for the start of a switch, so the paths get only backslashes.
        #[cfg(windows)]
        let backslashed = |path: &Path| path.to_string_lossy().replace('/', "\\");
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(target, link).is_ok()
            || std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J", &backslashed(link), &backslashed(target)])
                .output()
                .is_ok_and(|out| out.status.success());
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(target, link).is_ok();
        made
    }

    #[test]
    fn links_are_not_followed() {
        let local = folder("links");
        let old = local.join(OLD_FOLDER);
        let new = local.join(IDENTIFIER);
        let outside = local.join("outside");
        write(&outside.join("private.txt"), "not the deck's");
        write(&old.join("art/ships/aurora.svg"), "<svg/>");
        write(&old.join("EBWebView/Default/Local Storage/leveldb/000003.log"), "settings");
        write(&new.join("art/examples/example.svg"), "new example"); // so the art moves in one by one
        write(&new.join("art/linked/mine.txt"), "new"); // a folder of the same name, to move into
        if !link_folder(&outside, &old.join("art/linked"))
            || !link_folder(&outside, &old.join("EBWebView/Default/Local Storage/linked"))
        {
            eprintln!("this PC does not allow links; skipping");
            fs::remove_dir_all(&local).unwrap();
            return;
        }

        assert!(migrate(&local).unwrap());
        assert!(new.join("art/ships/aurora.svg").exists());
        assert!(!exists(&new.join("art/linked/private.txt")), "nothing is moved out through the link");
        assert!(!exists(&new.join("EBWebView/Default/Local Storage/linked")), "the link is not copied");
        assert_eq!(fs::read_to_string(outside.join("private.txt")).unwrap(), "not the deck's");
        fs::remove_dir_all(&local).unwrap();
    }

    #[test]
    fn nothing_to_do_without_old_data() {
        let local = folder("none");
        fs::create_dir_all(&local).unwrap();
        assert!(!migrate(&local).unwrap());
        assert!(!local.join(IDENTIFIER).exists());
        fs::remove_dir_all(&local).unwrap();
    }
}
