//! Reads the number on the radar signature tag from the pixels of a picture. No dependencies, no capture, no files.

pub mod digits;
pub mod find;
pub mod net;
pub mod pose;
pub mod repeat;
pub mod shape;
pub mod strip;

use digits::{Limits, Why};
use find::Found;
use strip::Pixels;

/// How the reader is set. One picture alone may still be wrong now and then: show a number only when `repeat` says so.
/// Chosen on drawn tags, never on real ones.
pub const LIMITS: Limits = Limits { sure: 0.97, comma: 0.8, stray: 0.15 };
/// Below this a place is no pin.
const PIN: f32 = 0.6;
/// How many of the likeliest places are read.
const TRIES: usize = 3;

/// Why there is no number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotRead {
    NoTag,
    /// Something bright lies behind or over the digits. The next picture may be better.
    Disturbed,
    Unsure,
    /// Read, but not one of the possible values. Never replaced by one that is.
    NotPossible(u32),
}

/// A part of the screen in pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Part {
    pub left: usize,
    pub top: usize,
    pub width: usize,
    pub height: usize,
}

/// Where the middle of the plate is while the player looks ahead, as shares of the screen. Measured in the MOLE.
const AHEAD: (f32, f32) = (0.5, 0.36);
/// How far the pin may be off the place it is expected at, sideways and up or down, in units.
const ROOM: (f32, f32) = (45.0, 35.0);
/// From the plate's middle to the pin, for a number of five digits.
const TO_PIN: f32 = -20.0;

/// The part of the screen that `read` needs. The HUD's size goes by the height, also on wide screens.
pub fn part_ahead(screen_width: usize, screen_height: usize) -> Part {
    let unit = screen_height as f32 / 2160.0;
    let (x, y) = (screen_width as f32 * AHEAD.0, screen_height as f32 * AHEAD.1);
    let clip = |v: f32, most: usize| v.clamp(0.0, most as f32) as usize;
    let (left, top) = (clip(x - 100.0 * unit, screen_width), clip(y - 56.0 * unit, screen_height));
    let (right, low) = (clip(x + 116.0 * unit, screen_width), clip(y + 56.0 * unit, screen_height));
    Part { left, top, width: right - left, height: low - top }
}

/// The number on the tag in a picture of `part_ahead`. `screen_height` is that of the whole screen. `possible`: the
/// values a tag can show, sorted, or none to take any. The list only turns numbers away.
pub fn read(pixels: &Pixels, screen_height: usize, possible: Option<&[u32]>) -> Result<u32, NotRead> {
    if !whole(pixels) {
        return Err(NotRead::NoTag);
    }
    listed(read_pins(pixels, &pins_ahead(pixels, screen_height), &LIMITS), possible)
}

/// The places in a picture of `part_ahead` that look most like the pin, best first.
pub fn pins_ahead(pixels: &Pixels, screen_height: usize) -> Vec<Found> {
    let unit = screen_height as f32 / 2160.0;
    let (x, y) = (pixels.width as f32 / 2.0 + (TO_PIN - 8.0) * unit, pixels.height as f32 / 2.0);
    find::pins(pixels, [x - ROOM.0 * unit, y - ROOM.1 * unit, x + ROOM.0 * unit, y + ROOM.1 * unit], unit)
}

/// Whether there are as many pixels as the size says, and enough for a tag.
fn whole(pixels: &Pixels) -> bool {
    pixels.width >= 40 && pixels.height >= 20 && pixels.rgba.len() >= pixels.width * pixels.height * 4
}

fn listed(read: Result<u32, NotRead>, possible: Option<&[u32]>) -> Result<u32, NotRead> {
    match (read, possible) {
        (Ok(number), Some(list)) if list.binary_search(&number).is_err() => Err(NotRead::NotPossible(number)),
        _ => read,
    }
}

/// Reads beside each likely pin. Two different numbers are none.
pub fn read_pins(pixels: &Pixels, pins: &[Found], limits: &Limits) -> Result<u32, NotRead> {
    decide(&looks(pixels, pins), limits)
}

/// What stands beside each pin that is worth a look.
pub fn looks(pixels: &Pixels, pins: &[Found]) -> Vec<Vec<Vec<f32>>> {
    pins.iter().filter(|p| p.like >= PIN).take(TRIES).map(|p| look(pixels, &p.pose)).collect()
}

pub fn decide(looks: &[Vec<Vec<f32>>], limits: &Limits) -> Result<u32, NotRead> {
    let mut number = None;
    let mut reason = NotRead::NoTag;
    for look in looks {
        match digits::number(look, limits) {
            Ok(n) if number.is_some_and(|m| m != n) => return Err(NotRead::Unsure),
            Ok(n) => number = Some(n),
            Err(why) if reason == NotRead::NoTag => {
                reason = match why {
                    Why::Nothing => NotRead::NoTag,
                    Why::Covered => NotRead::Disturbed,
                    Why::Unsure => NotRead::Unsure,
                }
            }
            Err(_) => {}
        }
    }
    number.ok_or(reason)
}

/// What each network says to the strip beside a pin.
pub fn look(pixels: &Pixels, pose: &pose::Pose) -> Vec<Vec<f32>> {
    let strip = strip::cut(pixels, pose).0;
    weights().iter().map(|w| net::run(w, &strip)).collect()
}

/// The networks, unpacked once.
fn weights() -> &'static [Vec<f32>] {
    static WEIGHTS: std::sync::OnceLock<Vec<Vec<f32>>> = std::sync::OnceLock::new();
    WEIGHTS.get_or_init(|| {
        const BYTES: &[u8] = include_bytes!("weights.bin");
        const { assert!(!BYTES.is_empty() && BYTES.len().is_multiple_of(net::SIZE * 4), "weights of another size") };
        let all: Vec<f32> = BYTES.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
        all.as_chunks::<{ net::SIZE }>().0.iter().map(|w| w.to_vec()).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Without fonts there is no drawn tag here. Reading was judged on many, by tools that are not part of the deck.
    fn noise(width: usize, height: usize) -> Vec<u8> {
        let mut n = 1u32;
        (0..width * height * 4).map(|_| {
            n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (n >> 24) as u8
        }).collect()
    }

    #[test]
    fn no_tag_where_there_is_none() {
        for screen in [(1920, 1080), (2560, 1440), (3440, 1440), (3840, 2160), (5120, 1440)] {
            let part = part_ahead(screen.0, screen.1);
            assert!(part.left + part.width <= screen.0 && part.top + part.height <= screen.1);
            for rgba in [noise(part.width, part.height), vec![0; part.width * part.height * 4], vec![255; part.width * part.height * 4]] {
                assert_eq!(read(&Pixels { rgba: &rgba, width: part.width, height: part.height }, screen.1, None), Err(NotRead::NoTag));
            }
        }
    }

    #[test]
    fn wrong_sizes_do_no_harm() {
        let rgba = noise(60, 60);
        for (width, height, screen) in [(0, 0, 0), (1, 1, 2160), (60, 60, 0), (60, 60, 100_000), (600, 60, 2160), (60, 60, 1080)] {
            let pixels = Pixels { rgba: &rgba, width, height };
            assert!(read(&pixels, screen, None).is_err());
        }
        assert_eq!(part_ahead(0, 0), Part { left: 0, top: 0, width: 0, height: 0 });
    }

    #[test]
    fn the_list_only_turns_away() {
        let list = [4000, 4300];
        assert_eq!(listed(Ok(4000), Some(&list)), Ok(4000));
        assert_eq!(listed(Ok(4001), Some(&list)), Err(NotRead::NotPossible(4001)));
        assert_eq!(listed(Ok(4001), None), Ok(4001));
        assert_eq!(listed(Err(NotRead::Unsure), Some(&list)), Err(NotRead::Unsure));
    }
}
