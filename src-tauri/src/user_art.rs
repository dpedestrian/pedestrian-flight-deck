//! Art the player adds themselves, from the `art` folder in the deck's data folder:
//!
//! - `art/<picture>.<type>` replaces one of the deck's pictures (player, vehicles);
//! - `art/ships/<class name>.<type>` is the picture for one ship (or vehicle) only;
//! - `art/backgrounds/<scene>.<svg|png|jpg|jpeg|webp>` replaces a window background.
//!
//! A picture can be an SVG drawing, a PNG or WebP image, or a 3D model (GLB, glTF, OBJ, STL) that
//! the window draws from above once and keeps as a flat picture (ui/models.js). This only finds and
//! reads the files.
//!
//! Listing checks each picture (name, size, type) without reading it: the window asks for a
//! picture's bytes with `read_file` only when it needs it. The main pictures load at start; a ship's
//! picture only when the player is in a matching ship, so a folder of hundreds of ships costs little. The window cleans each picture (pictures.js) and keeps the
//! deck's own art for any file that is missing, unreadable or unusable, so a bad file never leaves a
//! gap. Nothing here is sent anywhere or copied into recordings.

use std::{fs, io::Read, path::Path, time::UNIX_EPOCH};

use serde::Serialize;

/// The pictures a file can replace, as `art/<name>.<type>`.
pub const PICTURES: &[&str] = &["onfoot", "eva", "spaceship", "ground", "gravlev", "boat"];
/// The backgrounds a file can replace, as `art/backgrounds/<name>.<type>`.
pub const BACKGROUNDS: &[&str] = &["flight", "onfoot", "eva", "mining"];
/// The guide written into the folder, for players making art.
pub const GUIDE: &str = include_str!("../../CUSTOM-ART.md");
pub const GUIDE_FILE: &str = "README - how to add art.txt";
/// The deck's own pictures, put in `art/examples` to start from. The deck does not read that folder.
const EXAMPLES: &[(&str, &str)] = &[
    ("onfoot.svg", include_str!("../../ui/pictures/onfoot.svg")),
    ("eva.svg", include_str!("../../ui/pictures/eva.svg")),
    ("spaceship.svg", include_str!("../../ui/pictures/spaceship.svg")),
    ("ground.svg", include_str!("../../ui/pictures/ground.svg")),
    ("gravlev.svg", include_str!("../../ui/pictures/gravlev.svg")),
    ("boat.svg", include_str!("../../ui/pictures/boat.svg")),
];

const PICTURE_MAX_BYTES: u64 = 512 * 1024;
const PICTURE_IMAGE_MAX_BYTES: u64 = 2 * 1024 * 1024;
/// Models with textures are large. The window checks what is in them against limits of its own.
const MODEL_MAX_BYTES: u64 = 100 * 1024 * 1024;
/// Picture types in the order they are tried when there are several for the same picture. A JPG (or
/// any image without see-through parts) has its plain background taken out by the window.
const PICTURE_TYPES: &[&str] = &["svg", "png", "webp", "glb", "gltf", "obj", "stl", "jpg", "jpeg"];
const MODEL_TYPES: &[&str] = &["glb", "gltf", "obj", "stl"];
/// More ship files than this are not looked at.
const MAX_SHIP_FILES: usize = 300;
const BACKGROUND_MAX_BYTES: u64 = 4 * 1024 * 1024;
/// More files than this in one folder are not looked at.
const MAX_FILES: usize = 60;
/// Background types in the order one is chosen when there are several for the same background.
const BACKGROUND_TYPES: &[&str] = &["svg", "png", "jpg", "jpeg", "webp"];
const IMAGE_TYPES: &[(&str, &str)] = &[
    ("svg", "image/svg+xml"),
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("webp", "image/webp"),
];

/// One file in the art folder, and what the deck can do with it.
#[derive(Debug, Serialize)]
pub struct ArtFile {
    /// The file's path inside the art folder, such as `backgrounds/flight.png`.
    pub file: String,
    /// `picture`, `ship` or `background`, or `None` for a file the deck has no use for.
    pub kind: Option<&'static str>,
    /// The picture or background it replaces, or for a ship the name it is for, loosened (`key`).
    pub name: Option<String>,
    /// A picture's type (`svg`, `png`, `jpg`, `webp`, or a model type). The window asks for its
    /// bytes with `read_art_file` when it needs the picture.
    pub format: Option<String>,
    /// A model's type (`glb`, `gltf`, `obj` or `stl`), for its Other side button.
    pub model: Option<String>,
    /// A model's size and time of change. The window keeps the finished picture for as long as this
    /// stays the same.
    pub stamp: Option<String>,
    /// A background, as a data URL.
    pub url: Option<String>,
    /// Why the file is not used, in words for the player.
    pub problem: Option<String>,
}

impl ArtFile {
    fn new(file: String, kind: Option<&'static str>, name: Option<&str>) -> Self {
        Self { file, kind, name: name.map(str::to_owned), format: None, model: None, stamp: None, url: None, problem: None }
    }
    fn problem(mut self, problem: impl Into<String>) -> Self {
        self.problem = Some(problem.into());
        self
    }
}

/// Makes the art folder ready for the player: its backgrounds and examples folders, the guide
/// (rewritten each time, so it matches this version of the deck) and any example that is missing.
pub fn prepare(folder: &Path) -> std::io::Result<()> {
    fs::create_dir_all(folder.join("backgrounds"))?;
    fs::create_dir_all(folder.join("ships"))?;
    fs::create_dir_all(folder.join("examples"))?;
    fs::write(folder.join(GUIDE_FILE), GUIDE.replace("\r\n", "\n").replace('\n', "\r\n"))?;
    for (file, text) in EXAMPLES {
        let path = folder.join("examples").join(file);
        if !path.exists() {
            fs::write(path, text)?;
        }
    }
    Ok(())
}

/// Reads the art folder. A missing folder is no art. Every candidate picture file is listed, in the
/// order to try them: the window uses the first one for each picture that it can show.
pub fn read(folder: &Path) -> Vec<ArtFile> {
    let mut found = Vec::new();
    for file in art_files(folder, PICTURE_TYPES, MAX_FILES) {
        found.push(picture(folder, None, file));
    }
    for file in art_files(&folder.join("ships"), PICTURE_TYPES, MAX_SHIP_FILES) {
        found.push(picture(folder, Some("ships"), file));
    }
    let mut used = Vec::new();
    for file in art_files(&folder.join("backgrounds"), BACKGROUND_TYPES, MAX_FILES) {
        found.push(background(folder, file, &mut used));
    }
    found
}

/// A picture's bytes, for a file `read` listed: `<picture>.<type>` or `ships/<name>.<type>`.
pub fn read_file(folder: &Path, file: &str) -> Result<Vec<u8>, String> {
    const NOT_ART: &str = "Not a picture in the art folder.";
    let (sub, name) = match file.split('/').collect::<Vec<_>>()[..] {
        [name] => (None, name),
        ["ships", name] => (Some("ships"), name),
        _ => return Err(NOT_ART.into()),
    };
    if !plain_file_name(name) {
        return Err(NOT_ART.into());
    }
    let (stem, extension) = name.rsplit_once('.').ok_or(NOT_ART)?;
    let extension = extension.to_ascii_lowercase();
    // Both kinds of name are held to the ship-name characters: `key` alone drops everything else,
    // so `\\host\on\foot.svg` would pass as "onfoot".
    let named = ship_name(stem)
        && match sub {
            None => PICTURES.contains(&compact(&key(stem)).as_str()),
            Some(_) => true,
        };
    if !named || !PICTURE_TYPES.contains(&extension.as_str()) {
        return Err(NOT_ART.into());
    }
    let path = sub.map_or_else(|| folder.to_path_buf(), |s| folder.join(s)).join(name);
    read_limited(&path, picture_limit(&extension))
}

/// Whether a name is one plain file name, nothing that could lead out of the folder: no drive, no
/// `\\server\share` (which would make Windows connect to that server and offer the player's
/// sign-in), no `..` and no folders.
fn plain_file_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    matches!((parts.next(), parts.next()), (Some(std::path::Component::Normal(_)), None))
}

fn picture_limit(extension: &str) -> u64 {
    match extension {
        "svg" => PICTURE_MAX_BYTES,
        "png" | "webp" | "jpg" | "jpeg" => PICTURE_IMAGE_MAX_BYTES,
        _ => MODEL_MAX_BYTES,
    }
}

/// The first bytes of a file, to check its type without reading it all.
fn read_head(path: &Path, max: usize) -> std::io::Result<Vec<u8>> {
    let mut head = Vec::with_capacity(max);
    fs::File::open(path)?.take(max as u64).read_to_end(&mut head)?;
    Ok(head)
}

/// A ship file's name is a ship's class name (DRAK_Cutlass_Black) or its name (Drake Cutlass Black),
/// or the start of one: letters and digits, with _, -, spaces or dots between words.
fn ship_name(stem: &str) -> bool {
    stem.len() <= 80
        && stem.bytes().any(|b| b.is_ascii_alphanumeric())
        && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b"_- .".contains(&b))
}

/// A name loosened for matching: lower case, with each run of other characters (-, spaces, dots)
/// as one _. "RSI-Apollo Medivac" and "rsi_apollo_medivac" are both "rsi_apollo_medivac".
/// pictures.js loosens the ship's names the same way.
fn key(stem: &str) -> String {
    let mut out = String::new();
    for c in stem.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('_') {
            out.push('_');
        }
    }
    out.trim_end_matches('_').to_owned()
}

/// A loosened name without separators, for the fixed picture and background names: "On Foot",
/// "on-foot" and "onfoot" are all "onfoot".
fn compact(key: &str) -> String {
    key.replace('_', "")
}

/// The art files in a folder of the given types, as (loosened name, type, file name), by name and
/// then in the order of the types. Other files (the guide, an editor's backups) are left alone.
fn art_files(folder: &Path, types: &[&str], max: usize) -> Vec<(String, String, String)> {
    let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
    let mut files: Vec<_> = entries
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|entry| {
            let file = entry.file_name().to_string_lossy().into_owned();
            let (stem, extension) = file.rsplit_once('.')?;
            let (stem, extension) = (key(stem), extension.to_ascii_lowercase());
            types.contains(&extension.as_str()).then_some((stem, extension, file))
        })
        .take(max)
        .collect();
    let rank = |extension: &str| types.iter().position(|t| *t == extension);
    files.sort_by(|a, b| compact(&a.0).cmp(&compact(&b.0)).then(rank(&a.1).cmp(&rank(&b.1))).then(a.0.cmp(&b.0)));
    files
}

fn picture(folder: &Path, sub: Option<&str>, (stem, extension, file): (String, String, String)) -> ArtFile {
    let (shown, path) = match sub {
        None => (file.clone(), folder.join(&file)),
        Some(sub) => (format!("{sub}/{file}"), folder.join(sub).join(&file)),
    };
    let art = match sub {
        None => match PICTURES.iter().find(|p| **p == compact(&stem)).filter(|_| ship_name(file.rsplit_once('.').map_or("", |(s, _)| s))) {
            Some(name) => ArtFile::new(shown, Some("picture"), Some(name)),
            None => {
                return ArtFile::new(shown, None, None)
                    .problem(format!("Not a picture name the deck uses. Pictures are {}.", list(PICTURES, "")))
            }
        },
        Some(_) if ship_name(file.rsplit_once('.').map_or("", |(s, _)| s)) => ArtFile::new(shown, Some("ship"), Some(&stem)),
        Some(_) => {
            return ArtFile::new(shown, None, None).problem(
                "Ship files are named after the ship, such as DRAK_Cutlass_Black or Drake Cutlass Black: letters and digits, with _, -, spaces or dots between words.",
            )
        }
    };
    let limit = picture_limit(&extension);
    let (size, changed) = match fs::metadata(&path) {
        Ok(meta) => (meta.len(), meta.modified().ok()),
        Err(e) => return art.problem(format!("Could not read the file: {e}")),
    };
    if size == 0 {
        return art.problem("The file is empty.");
    }
    if size > limit {
        return art.problem(too_big(size, limit));
    }
    let model = MODEL_TYPES.contains(&extension.as_str());
    if !model {
        match read_head(&path, 4096) {
            Err(e) => return art.problem(format!("Could not read the file: {e}")),
            Ok(head) if extension == "svg" && std::str::from_utf8(&head).is_err() && head.len() < 4096 => {
                return art.problem("Not a text SVG file. Save it from your drawing program as plain SVG.")
            }
            Ok(head) if !looks_like(&head, &extension) => return art.problem(not_this_type(&extension)),
            Ok(_) => {}
        }
    }
    // Without a time there is no stamp, and the model is drawn each time.
    let stamp = changed
        .filter(|_| model)
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|t| format!("{size}-{}", t.as_nanos()));
    ArtFile { model: model.then(|| extension.clone()), stamp, format: Some(extension), ..art }
}

fn mime(extension: &str) -> &'static str {
    IMAGE_TYPES.iter().find(|(t, _)| *t == extension).map_or("application/octet-stream", |(_, m)| m)
}

fn not_this_type(extension: &str) -> String {
    format!("The file's contents are not a {} image. It may be damaged, or renamed from another type.", extension.to_ascii_uppercase())
}

fn background(folder: &Path, (stem, extension, file): (String, String, String), used: &mut Vec<String>) -> ArtFile {
    let shown = format!("backgrounds/{file}");
    let Some(name) = BACKGROUNDS.iter().find(|b| **b == compact(&stem)) else {
        return ArtFile::new(shown, None, None)
            .problem(format!("Not a background name the deck uses. Backgrounds are {}.", list(BACKGROUNDS, "")));
    };
    let art = ArtFile::new(shown, Some("background"), Some(name));
    if used.iter().any(|u| u == name) {
        return art.problem(format!("Another {name} background is used instead: keep one file per background."));
    }
    let bytes = match read_limited(&folder.join("backgrounds").join(&file), BACKGROUND_MAX_BYTES) {
        Ok(bytes) => bytes,
        Err(problem) => return art.problem(problem),
    };
    if !looks_like(&bytes, &extension) {
        return art.problem(not_this_type(&extension));
    }
    used.push((*name).to_owned());
    ArtFile { url: Some(format!("data:{};base64,{}", mime(&extension), base64(&bytes))), ..art }
}

/// The "Too big" problem, in the units the guide (CUSTOM-ART.md) gives the limit in: MB for limits
/// of a megabyte or more, KB below.
fn too_big(size: u64, limit: u64) -> String {
    const MB: u64 = 1024 * 1024;
    if limit >= MB {
        format!("Too big: {} MB. The most is {} MB.", size.div_ceil(MB), limit / MB)
    } else {
        format!("Too big: {} KB. The most is {} KB.", size.div_ceil(1024), limit / 1024)
    }
}

/// A whole file, if it is no bigger than `max`. Links and other reparse points are refused rather
/// than followed: the file is opened as itself, not as what it points to, and checked through that
/// open file, so nothing can be swapped in between the check and the read. Reading stops one byte
/// past the limit, so a file that grows after the check is still caught.
fn read_limited(path: &Path, max: u64) -> Result<Vec<u8>, String> {
    let unreadable = |e: std::io::Error| format!("Could not read the file: {e}");
    let file = open_not_following(path).map_err(unreadable)?;
    let meta = file.metadata().map_err(unreadable)?;
    if !meta.is_file() || is_reparse_point(&meta) {
        return Err("Not a plain file: links to files are not followed.".into());
    }
    let size = meta.len();
    if size > max {
        return Err(too_big(size, max));
    }
    if size == 0 {
        return Err("The file is empty.".into());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(max + 1).read_to_end(&mut bytes).map_err(unreadable)?;
    if bytes.len() as u64 > max {
        return Err(too_big(bytes.len() as u64, max));
    }
    Ok(bytes)
}

/// Opens a file for reading; if it is a link or other reparse point, opens that and not its target.
#[cfg(windows)]
fn open_not_following(path: &Path) -> std::io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    fs::OpenOptions::new().read(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path)
}

#[cfg(not(windows))]
fn open_not_following(path: &Path) -> std::io::Result<fs::File> {
    if fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(std::io::Error::other("the file is a link"));
    }
    fs::File::open(path)
}

#[cfg(windows)]
fn is_reparse_point(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_: &fs::Metadata) -> bool {
    false
}

/// Whether the bytes start as the file type says. The window still decodes the image before use.
fn looks_like(bytes: &[u8], extension: &str) -> bool {
    match extension {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "webp" => bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "svg" => String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).contains("<svg"),
        _ => false,
    }
}

fn list(names: &[&str], suffix: &str) -> String {
    let names: Vec<_> = names.iter().map(|n| format!("{n}{suffix}")).collect();
    match names.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
        _ => names.concat(),
    }
}

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = u32::from(chunk[0]) << 16 | u32::from(*chunk.get(1).unwrap_or(&0)) << 8 | u32::from(*chunk.get(2).unwrap_or(&0));
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            out.push(if i <= chunk.len() { ALPHABET[(n >> shift & 63) as usize] as char } else { '=' });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard_alphabet_and_padding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xFF, 0xFE, 0x00]), "//4A");
    }

    #[test]
    fn too_big_says_the_units_of_the_guide() {
        assert_eq!(too_big(600 * 1024, PICTURE_MAX_BYTES), "Too big: 600 KB. The most is 512 KB.");
        assert_eq!(too_big(5 * 1024 * 1024 + 1, BACKGROUND_MAX_BYTES), "Too big: 6 MB. The most is 4 MB.");
        assert_eq!(too_big(120 * 1024 * 1024, MODEL_MAX_BYTES), "Too big: 120 MB. The most is 100 MB.");
    }

    #[test]
    fn read_limited_keeps_to_the_limit_and_refuses_links() {
        let folder = std::env::temp_dir().join(format!("pfd-art-limit-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join("a.svg");
        fs::write(&file, b"12345").unwrap();
        assert_eq!(read_limited(&file, 5).unwrap(), b"12345");
        assert!(read_limited(&file, 4).unwrap_err().starts_with("Too big"));
        assert!(read_limited(&folder, 5).is_err(), "a folder is not a file");
        assert!(read_limited(&folder.join("missing.svg"), 5).unwrap_err().starts_with("Could not read"));
        let link = folder.join("link.svg");
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&file, &link).is_ok();
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&file, &link).is_ok();
        if linked {
            assert!(read_limited(&link, 5).is_err(), "a link is not followed");
        } else {
            eprintln!("this PC does not allow links; the link case is skipped");
        }
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn art_files_are_used_or_say_why_not() {
        let folder = std::env::temp_dir().join(format!("pfd-art-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        assert!(read(&folder).is_empty(), "no folder is no art");
        prepare(&folder).unwrap();
        assert_eq!(fs::read_dir(folder.join("examples")).unwrap().count(), PICTURES.len(), "an example for each picture");
        assert!(read(&folder).is_empty(), "the guide and examples are not art");
        fs::write(folder.join("Spaceship.SVG"), "<svg xmlns='http://www.w3.org/2000/svg'/>").unwrap();
        fs::write(folder.join("hornet.svg"), "<svg/>").unwrap();
        fs::write(folder.join("eva.jpg"), [0xFF, 0xD8, 0xFF, 0]).unwrap();
        fs::write(folder.join("gravlev.png"), b"\x89PNG\r\n\x1a\nrest").unwrap();
        fs::write(folder.join("onfoot.webp"), b"not webp").unwrap();
        fs::write(folder.join("spaceship.glb"), b"glTF").unwrap();
        fs::create_dir_all(folder.join("ships")).unwrap();
        fs::write(folder.join("ships/DRAK_Cutlass.stl"), b"solid").unwrap();
        fs::write(folder.join("ships/Drake-Cutlass Black.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(folder.join("ships/schiff_ä.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(folder.join("On-Foot.svg"), "<svg/>").unwrap();
        fs::write(folder.join("boat.svg"), "").unwrap();
        fs::write(folder.join("ground.svg"), vec![b' '; PICTURE_MAX_BYTES as usize + 1]).unwrap();
        let png = b"\x89PNG\r\n\x1a\nrest";
        fs::write(folder.join("backgrounds/flight.png"), png).unwrap();
        fs::write(folder.join("backgrounds/flight.jpg"), [0xFF, 0xD8, 0xFF, 0]).unwrap();
        fs::write(folder.join("backgrounds/mining.jpg"), png).unwrap();
        fs::write(folder.join("backgrounds/onfoot.svg"), "<?xml?><svg viewBox='0 0 1 1'/>").unwrap();

        let art = read(&folder);
        let find = |file: &str| art.iter().find(|a| a.file == file).unwrap_or_else(|| panic!("{file} listed"));
        assert_eq!(art.len(), 16, "the guide and examples are not listed: {art:?}");
        let order: Vec<_> = art.iter().map(|a| a.file.as_str()).take(2).collect();
        assert_eq!(order, ["boat.svg", "eva.jpg"], "by name, then type");
        let files: Vec<_> = art.iter().map(|a| a.file.as_str()).collect();
        let at = |file: &str| files.iter().position(|f| *f == file).unwrap();
        assert!(at("Spaceship.SVG") < at("spaceship.glb"), "the SVG is tried before the model");
        assert!(at("On-Foot.svg") < at("onfoot.webp"), "loosened names sort together");
        let on_foot = find("On-Foot.svg");
        assert_eq!((on_foot.kind, on_foot.name.as_deref()), (Some("picture"), Some("onfoot")));

        let ship = find("Spaceship.SVG");
        assert_eq!((ship.kind, ship.name.as_deref(), ship.problem.as_deref()), (Some("picture"), Some("spaceship"), None));
        assert_eq!(ship.format.as_deref(), Some("svg"));
        assert!(read_file(&folder, "Spaceship.SVG").unwrap().starts_with(b"<svg"));
        assert!(find("hornet.svg").problem.as_deref().unwrap().contains("onfoot, eva"));
        assert_eq!((find("eva.jpg").format.as_deref(), find("eva.jpg").problem.as_deref()), (Some("jpg"), None));
        assert_eq!(find("gravlev.png").format.as_deref(), Some("png"));
        assert_eq!(read_file(&folder, "gravlev.png").unwrap(), b"\x89PNG\r\n\x1a\nrest");
        assert!(find("onfoot.webp").problem.as_deref().unwrap().contains("not a WEBP image"));
        let model = find("spaceship.glb");
        assert_eq!((model.model.as_deref(), model.format.as_deref(), model.problem.as_deref()), (Some("glb"), Some("glb"), None));
        assert!(model.stamp.as_deref().unwrap().starts_with("4-"), "a model's size and time: {:?}", model.stamp);
        assert_eq!(find("gravlev.png").stamp, None);
        fs::write(folder.join("spaceship.glb"), b"glTF2").unwrap();
        let changed = read(&folder).into_iter().find(|a| a.file == "spaceship.glb").unwrap();
        assert_ne!(changed.stamp, model.stamp, "a changed file has another stamp");
        fs::write(folder.join("spaceship.glb"), b"glTF").unwrap();
        assert_eq!(read_file(&folder, "spaceship.glb").unwrap(), b"glTF");
        let ship = find("ships/DRAK_Cutlass.stl");
        assert_eq!((ship.kind, ship.name.as_deref(), ship.model.as_deref()), (Some("ship"), Some("drak_cutlass"), Some("stl")));
        assert_eq!(read_file(&folder, "ships/DRAK_Cutlass.stl").unwrap(), b"solid");
        assert_eq!(read_file(&folder, "ships/Drake-Cutlass Black.png").unwrap(), b"\x89PNG\r\n\x1a\n");
        let named = find("ships/Drake-Cutlass Black.png");
        assert_eq!((named.kind, named.name.as_deref()), (Some("ship"), Some("drake_cutlass_black")));
        assert!(find("ships/schiff_ä.png").problem.as_deref().unwrap().contains("letters and digits"));
        assert_eq!(key("  RSI-Apollo  Medivac. "), "rsi_apollo_medivac");
        for outside in ["../secret.glb", "ships/../x.glb", "ships/..glb", "hornet.glb", "README - how to add art.txt", "backgrounds/flight.png", "a/b/c.glb", "ships/x?.stl", "ships\\..\\x.glb", "\\\\on\\foot.svg", "C:\\x\\onfoot.svg", "..\\onfoot.svg", "C:onfoot.svg", "/onfoot.svg", "\\onfoot.svg", "ships/\\\\server\\share.png", "ships/C:\\x.png", "on:foot.svg"] {
            assert!(read_file(&folder, outside).is_err(), "{outside} refused");
        }
        assert!(find("boat.svg").problem.as_deref().unwrap().contains("empty"));
        assert!(find("ground.svg").problem.as_deref().unwrap().starts_with("Too big"));

        let flight = find("backgrounds/flight.png");
        assert_eq!(flight.url.as_deref(), Some(format!("data:image/png;base64,{}", base64(png)).as_str()));
        assert!(find("backgrounds/flight.jpg").problem.as_deref().unwrap().contains("Another flight background"));
        assert!(find("backgrounds/mining.jpg").problem.as_deref().unwrap().contains("not a JPG image"));
        assert!(find("backgrounds/onfoot.svg").url.as_deref().unwrap().starts_with("data:image/svg+xml;base64,"));
        fs::remove_dir_all(&folder).unwrap();
    }
}
