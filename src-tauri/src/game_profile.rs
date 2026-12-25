//! Finds the game's folders on this computer: the telemetry passphrase the game keeps, so the
//! player can connect without pasting it, and the game's own log (see `game_log`).
//!
//! The SDK says only that the game saves the passphrase "in your profile", or that the player
//! can set it in `user.cfg`. The folders and the file layout below come from a 5.0 install, not
//! from documentation, so every failure here just means "paste the passphrase instead".
//! The passphrase stays in the Rust backend: only the channel name goes to the window.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// Install folders the launcher offers, relative to a drive root.
const INSTALLS: [&str; 6] = [
    r"Program Files\Roberts Space Industries\StarCitizen",
    r"Roberts Space Industries\StarCitizen",
    r"RSI\StarCitizen",
    r"Games\Roberts Space Industries\StarCitizen",
    r"Games\StarCitizen",
    "StarCitizen",
];
const CHANNELS: [&str; 5] = ["LIVE", "PTU", "EPTU", "HOTFIX", "TECH-PREVIEW"];
const PROFILE: &str = r"user\Client\0\Profiles\default\attributes.xml";
const PROFILE_KEY: &str = "GameTelemetryPassphrase";
const CVAR: &str = "server.game.telemetry.passphrase";

/// Deliberately not `Debug`: it carries the passphrase.
pub struct Found {
    /// The game channel, such as `LIVE`.
    pub channel: String,
    pub passphrase: String,
}

/// The passphrase of the channel that saved one most recently, if any.
pub fn find() -> Option<Found> {
    let mut best: Option<(SystemTime, Found)> = None;
    for (channel, folder) in channel_folders() {
        if let Some((when, passphrase)) = read_channel(&folder) {
            if best.as_ref().is_none_or(|(newest, _)| when > *newest) {
                best = Some((when, Found { channel: channel.to_owned(), passphrase }));
            }
        }
    }
    best.map(|(_, found)| found)
}

/// The `Game.log` written most recently, of any channel: the one the running game writes.
pub fn newest_log() -> Option<PathBuf> {
    channel_folders()
        .into_iter()
        .filter_map(|(_, folder)| {
            let path = folder.join("Game.log");
            let when = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?;
            Some((when, path))
        })
        .max_by_key(|(when, _)| *when)
        .map(|(_, path)| path)
}

/// Each channel folder that exists, such as `E:\RSI\StarCitizen\LIVE`.
fn channel_folders() -> Vec<(&'static str, PathBuf)> {
    let mut found = Vec::new();
    for root in fixed_drives() {
        for install in INSTALLS {
            let install = root.join(install);
            if !install.is_dir() {
                continue;
            }
            for channel in CHANNELS {
                let folder = install.join(channel);
                if folder.is_dir() {
                    found.push((channel, folder));
                }
            }
        }
    }
    found
}

/// A passphrase in `user.cfg` wins: the game applies that file when it starts.
fn read_channel(folder: &Path) -> Option<(SystemTime, String)> {
    [(folder.join("user.cfg"), from_user_cfg as fn(&str) -> Option<String>),
     (folder.join(PROFILE), from_profile)]
        .into_iter()
        .find_map(|(path, read)| {
            let text = std::fs::read_to_string(&path).ok()?;
            let passphrase = read(&text)?;
            let when = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?;
            Some((when, passphrase))
        })
}

/// `server.game.telemetry.passphrase = Secret`, or the console form without `=`.
fn from_user_cfg(text: &str) -> Option<String> {
    text.lines().rev().find_map(|line| {
        let line = line.trim();
        line.get(..CVAR.len()).filter(|key| key.eq_ignore_ascii_case(CVAR))?;
        let rest = &line[CVAR.len()..];
        let value = match rest.trim_start().strip_prefix('=') {
            Some(value) => value,
            None if rest.starts_with(char::is_whitespace) => rest,
            None => return None, // A longer variable name that starts the same way.
        }
        .trim();
        let value = value.strip_prefix('"').and_then(|v| v.strip_suffix('"')).unwrap_or(value);
        (!value.is_empty()).then(|| value.to_owned())
    })
}

/// `<Attr name="GameTelemetryPassphrase" value="Secret"/>` in `attributes.xml`.
fn from_profile(text: &str) -> Option<String> {
    text.split("<Attr").skip(1).find_map(|tag| {
        let tag = &tag[..tag.find('>')?];
        (attribute(tag, "name")? == PROFILE_KEY)
            .then(|| attribute(tag, "value"))
            .flatten()
            .filter(|value| !value.is_empty())
    })
}

fn attribute(tag: &str, name: &str) -> Option<String> {
    let mut rest = tag;
    loop {
        let at = rest.find(name)?;
        let before = rest[..at].chars().next_back();
        let after = rest[at + name.len()..].trim_start();
        rest = &rest[at + name.len()..];
        if before.is_some_and(char::is_whitespace) {
            if let Some(quoted) = after.strip_prefix('=').map(str::trim_start) {
                let quote = quoted.chars().next().filter(|c| *c == '"' || *c == '\'')?;
                let value = &quoted[1..];
                return Some(unescape(&value[..value.find(quote)?]));
            }
        }
    }
}

fn unescape(value: &str) -> String {
    value
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// Local fixed disks only, so a sleeping network or removable drive cannot stall the search.
#[cfg(windows)]
fn fixed_drives() -> Vec<PathBuf> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    const DRIVE_FIXED: u32 = 3;
    // SAFETY: no arguments; returns a bit mask of drive letters.
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|bit| mask & (1 << bit) != 0)
        .map(|bit| format!("{}:\\", char::from(b'A' + bit)))
        .filter(|root| {
            let wide: Vec<u16> = root.encode_utf16().chain([0]).collect();
            // SAFETY: `wide` is a NUL-terminated UTF-16 string that outlives the call.
            unsafe { GetDriveTypeW(wide.as_ptr()) == DRIVE_FIXED }
        })
        .map(PathBuf::from)
        .collect()
}

#[cfg(not(windows))]
fn fixed_drives() -> Vec<PathBuf> {
    Vec::new() // The game runs only on Windows.
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_profile_attribute() {
        let xml = r#"<Attributes Version="35">
 <Attr name="GameTelemetryEnabled" value="1"/>
 <Attr name="GameTelemetryPassphrase" value="a&amp;b&lt;c&quot;d"/>
</Attributes>"#;
        assert_eq!(from_profile(xml).as_deref(), Some("a&b<c\"d"));
        assert_eq!(from_profile(r#"<Attr value="x" name="GameTelemetryPassphrase"/>"#).as_deref(), Some("x"));
        assert_eq!(from_profile(r#"<Attr name="GameTelemetryPassphrase" value=""/>"#), None);
        assert_eq!(from_profile(r#"<Attr name="GameTelemetryPassphraseOld" value="x"/>"#), None);
        assert_eq!(from_profile(r#"<Attr name="Other" value="GameTelemetryPassphrase"/>"#), None);
    }

    #[test]
    fn reads_user_cfg() {
        assert_eq!(from_user_cfg("server.game.telemetry.passphrase = MySecret123\n").as_deref(), Some("MySecret123"));
        assert_eq!(from_user_cfg("  Server.Game.Telemetry.Passphrase MySecret").as_deref(), Some("MySecret"));
        assert_eq!(from_user_cfg("server.game.telemetry.passphrase=\"a b\"").as_deref(), Some("a b"));
        assert_eq!(from_user_cfg("server.game.telemetry.passphrase =").as_deref(), None);
        assert_eq!(from_user_cfg("server.game.telemetry.passphrasex = no"), None);
        assert_eq!(from_user_cfg("-- server.game.telemetry.passphrase = no"), None);
        assert_eq!(from_user_cfg("server.game.telemetry.passphrase = old\nserver.game.telemetry.passphrase = new").as_deref(), Some("new"));
    }

    #[test]
    fn user_cfg_wins_over_the_profile() {
        let folder = std::env::temp_dir().join(format!("pfd-profile-{}", std::process::id()));
        let profile = folder.join(PROFILE);
        std::fs::create_dir_all(profile.parent().unwrap()).unwrap();
        std::fs::write(&profile, r#"<Attr name="GameTelemetryPassphrase" value="from-profile"/>"#).unwrap();
        assert_eq!(read_channel(&folder).unwrap().1, "from-profile");
        std::fs::write(folder.join("user.cfg"), "server.game.telemetry.passphrase = from-cfg").unwrap();
        assert_eq!(read_channel(&folder).unwrap().1, "from-cfg");
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
