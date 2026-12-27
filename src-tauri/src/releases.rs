//! Asks GitHub whether a newer version of the deck has been released.
//!
//! It only tells: the deck never downloads or installs anything. It runs when the player presses
//! "Check now", or once a day if they turned that on (off by default). The request carries the app's
//! name and nothing else about the player, the game or the version they have.
//!
//! The answer is not trusted beyond a version number: three plain numbers, or it is ignored. No
//! text or link from it reaches the window, which shows the project's address built into the deck.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::web;

const RELEASES: &str = "https://api.github.com/repos/dpedestrian/pedestrian-flight-deck/releases?per_page=20";
const USER_AGENT: &str = "PedestrianFlightDeck";
const TIMEOUT: Duration = Duration::from_secs(15);
/// One release is about 7 KB.
const MAX_BYTES: u64 = 2 << 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Version(u16, u16, u16);

/// The newest release, as the window gets it.
#[derive(Debug, PartialEq, Serialize)]
pub struct Latest {
    /// Written from the three numbers, never copied from the answer.
    pub version: String,
    /// Whether it is newer than this deck.
    pub newer: bool,
}

/// Pre-releases count: every release of the deck so far is one. Drafts are not public.
#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
}

/// "0.2.3" or "v0.2.3", and nothing else.
fn version(text: &str) -> Option<Version> {
    let mut parts = text.strip_prefix('v').unwrap_or(text).split('.').map(|part| {
        let plain = (1..=4).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit());
        if plain { part.parse().ok() } else { None }
    });
    let found = Version(parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(found)
}

fn latest(answer: &[u8], own: &str) -> Result<Latest, String> {
    let own = version(own).ok_or("The deck's own version is not three numbers")?;
    let releases: Vec<Release> = serde_json::from_slice(answer).map_err(|e| e.to_string())?;
    let newest = releases.iter().filter(|r| !r.draft).filter_map(|r| version(&r.tag_name)).max().ok_or("No release found")?;
    Ok(Latest { version: format!("{}.{}.{}", newest.0, newest.1, newest.2), newer: newest > own })
}

/// Blocking: run it off the async runtime.
pub fn check() -> Result<Latest, String> {
    let answer = web::get(&web::agent(TIMEOUT), RELEASES, USER_AGENT, MAX_BYTES)?;
    latest(&answer, env!("CARGO_PKG_VERSION"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_plain_versions() {
        assert_eq!(version("v0.2.3"), Some(Version(0, 2, 3)));
        assert_eq!(version("0.10.0"), Some(Version(0, 10, 0)));
        for bad in ["", "v", "0.2", "0.2.3.4", "0.2.3-beta", "vv0.2.3", "0.2.+3", " 0.2.3", "0..3", "0.2.99999", "<b>0.2.3</b>", "https://example.com/0.2.3"] {
            assert_eq!(version(bad), None, "{bad}");
        }
        // This deck's own version must be readable, or every check would fail.
        assert!(version(env!("CARGO_PKG_VERSION")).is_some());
    }

    #[test]
    fn finds_the_newest_release() {
        let answer = br#"[{"tag_name":"v0.9.0","draft":false,"prerelease":true,"html_url":"https://example.com"},
            {"tag_name":"v0.10.0","draft":false},{"tag_name":"v9.0.0","draft":true},{"tag_name":"get it at example.com"}]"#;
        assert_eq!(latest(answer, "0.9.0").unwrap(), Latest { version: "0.10.0".into(), newer: true });
        assert!(!latest(answer, "0.10.0").unwrap().newer);
        assert!(!latest(answer, "0.11.0").unwrap().newer);
        assert!(latest(b"[]", "0.2.2").is_err());
        assert!(latest(b"<html>", "0.2.2").is_err());
        assert!(latest(br#"{"message":"rate limit"}"#, "0.2.2").is_err());
    }

    /// Calls GitHub: run by hand with `cargo test -- --ignored live_check`.
    #[test]
    #[ignore = "calls GitHub"]
    fn live_check() {
        let found = check().unwrap();
        assert!(version(&found.version).unwrap() >= Version(0, 2, 2), "{found:?}");
    }
}
