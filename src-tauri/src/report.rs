//! Saves an incident report the player asked for, as a text file and a JSON file side by side, in
//! `Documents\Pedestrian Flight Deck`, for attaching to a bug report. The deck never sends it anywhere.

use std::io::Write;
use std::path::{Path, PathBuf};

/// A report is a few kilobytes; this stops a runaway page from filling the disk.
pub const MAX_BYTES: usize = 4 << 20;

/// The file name the page asked for, with anything a Windows file name cannot hold left out.
fn clean_stem(stem: &str) -> String {
    let kept: String = stem
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '(' | ')' | '.'))
        .take(80)
        .collect();
    let kept = kept.trim().trim_matches('.').trim();
    if kept.is_empty() { "Incident report".to_owned() } else { not_a_device(kept) }
}

/// Windows keeps some names for devices (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9, and to be
/// safe COM0 and LPT0), whatever follows the first dot: "NUL.txt" is no file. Such a name gets a `_`
/// after the device name.
fn not_a_device(stem: &str) -> String {
    let base = stem.split('.').next().unwrap_or_default().trim_end();
    let upper = base.to_uppercase();
    let numbered = |prefix: &str| {
        upper.strip_prefix(prefix).is_some_and(|n| {
            let mut digits = n.chars();
            matches!((digits.next(), digits.next()), (Some('0'..='9' | '¹' | '²' | '³'), None))
        })
    };
    if ["CON", "PRN", "AUX", "NUL"].contains(&upper.as_str()) || numbered("COM") || numbered("LPT") {
        format!("{base}_{}", &stem[base.len()..])
    } else {
        stem.to_owned()
    }
}

/// Writes `<stem>.txt` and `<stem>.json` in `folder`, never over an older report: a name that is
/// taken gets " (2)", " (3)" and so on. Returns the text file's path.
pub fn save(folder: &Path, stem: &str, text: &str, json: &str) -> std::io::Result<PathBuf> {
    if text.len() + json.len() > MAX_BYTES {
        return Err(std::io::Error::other("the report is too large"));
    }
    serde_json::from_str::<serde_json::Value>(json).map_err(std::io::Error::other)?;
    std::fs::create_dir_all(folder)?;
    let stem = clean_stem(stem);
    for n in 1..1000 {
        let name = if n == 1 { stem.clone() } else { format!("{stem} ({n})") };
        let (txt, js) = (folder.join(format!("{name}.txt")), folder.join(format!("{name}.json")));
        if js.exists() {
            continue;
        }
        let mut file = match std::fs::File::create_new(&txt) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };
        file.write_all(text.as_bytes())?;
        std::fs::File::create_new(&js)?.write_all(json.as_bytes())?;
        return Ok(txt);
    }
    Err(std::io::Error::other("too many reports with this name"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cleaned_and_never_reused() {
        assert_eq!(clean_stem(r"..\..\Windows\evil:name?.txt"), "Windowsevilname.txt");
        assert_eq!(clean_stem("  "), "Incident report");
        assert_eq!(clean_stem("Incident report 2026-12-22 15-30"), "Incident report 2026-12-22 15-30");
        for (device, kept) in [("CON", "CON_"), ("nul", "nul_"), ("Com1", "Com1_"), ("COM0", "COM0_"), ("LPT9.log", "LPT9_.log"), ("aux .x", "aux_ .x")] {
            assert_eq!(clean_stem(device), kept, "{device} is a device name");
        }
        for name in ["CONSOLE", "COM10", "LPT", "Nullsec", "PRN report"] {
            assert_eq!(clean_stem(name), name, "{name} is not a device name");
        }

        let folder = std::env::temp_dir().join(format!("pfd-report-{}", std::process::id()));
        let first = save(&folder, "Report", "one", "{}").unwrap();
        let second = save(&folder, "Report", "two", "[]").unwrap();
        assert_eq!(first.file_name().unwrap(), "Report.txt");
        assert_eq!(second.file_name().unwrap(), "Report (2).txt");
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "one");
        assert_eq!(std::fs::read_to_string(folder.join("Report (2).json")).unwrap(), "[]");
        assert!(save(&folder, "Bad", "x", "not json").is_err());
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
