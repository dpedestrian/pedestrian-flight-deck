//! Finds the two lines with the player's position in a picture of the corner, and makes each ready for the text
//! recognition. No text is recognised here.

use crate::capture::Picture;

/// Two lines right above each other that end the same.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Twins {
    /// The first row of pixels of the upper line.
    pub top: usize,
    /// From one line to the next, in pixels.
    pub pitch: usize,
}

/// The height of a line that is looked for, in pixels. In the two pictures of the game that were looked at it is 19 or 20.
const PITCH: std::ops::RangeInclusive<usize> = 12..=48;
/// How much of the end is compared: the three numbers are at least that long, in heights of a line.
const TAIL: usize = 12;
/// The longest line, in heights of a line. All letters are equally wide, 0.58 of the height.
pub const LONGEST: usize = 58;

/// The least that text stands out: the mean square of the steps from pixel to pixel. White text on grey has over 0.02.
const CONTRAST: f32 = 0.005;

/// The brightness that is white in it: the darkest of the three colours. Coloured lights go dark.
fn white(p: &[f32; 3]) -> f32 {
    p[0].min(p[1]).min(p[2])
}

/// Pairs of lines that end the same, the most alike first. At most `most`.
pub fn twins(picture: &Picture, most: usize) -> Vec<Twins> {
    let (width, height) = (picture.width, picture.height);
    // From each pixel to the next one: an even background falls away, however bright it is.
    let tail = (TAIL * PITCH.end()).min(width.saturating_sub(1));
    if tail == 0 {
        return Vec::new();
    }
    let steps: Vec<f32> = picture
        .pixels
        .chunks_exact(width)
        .flat_map(|row| row[width - tail - 1..].windows(2).map(|p| white(&p[1]) - white(&p[0])))
        .collect();
    // How alike two rows of pixels are, over the last `wide` pixels.
    let alike = |a: usize, b: usize, wide: usize| -> f32 {
        let end = |row: usize| &steps[(row + 1) * tail - wide..(row + 1) * tail];
        end(a).iter().zip(end(b)).map(|(x, y)| x * y).sum()
    };
    let mut found: Vec<(f32, Twins)> = Vec::new();
    for pitch in PITCH {
        let wide = (TAIL * pitch).min(tail);
        if height < 2 * pitch {
            break;
        }
        let own: Vec<f32> = (0..height).map(|row| alike(row, row, wide)).collect();
        // Added up from the top, so that any run of rows is one difference.
        let sums = |each: &mut dyn Iterator<Item = f32>| {
            each.scan(0.0f64, |sum, v| { *sum += f64::from(v); Some(*sum) }).collect::<Vec<f64>>()
        };
        let energy = sums(&mut std::iter::once(0.0).chain(own.iter().copied()));
        let near = sums(&mut std::iter::once(0.0).chain((0..height - pitch).map(|row| alike(row, row + pitch, wide))));
        let half = sums(&mut std::iter::once(0.0).chain((0..height - pitch).map(|row| alike(row, row + pitch / 2, wide))));
        for top in 0..=height - 2 * pitch {
            let both = ((energy[top + pitch] - energy[top]) * (energy[top + 2 * pitch] - energy[top + pitch])).sqrt();
            // A shade that changes evenly has the same tiny steps everywhere.
            if both < f64::from(CONTRAST) * (pitch * wide) as f64 {
                continue;
            }
            // Upright things such as a wall's edge are alike at every distance, text only from line to line.
            let score = ((near[top + pitch] - near[top]) - (half[top + pitch] - half[top]).max(0.0)) / both;
            if score > 0.35 {
                found.push((score as f32, Twins { top: between(&own, top, pitch), pitch }));
            }
        }
    }
    found.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut best: Vec<Twins> = Vec::new();
    for (_, twins) in found {
        if best.iter().all(|b| b.top.abs_diff(twins.top) * 2 > b.pitch) {
            best.push(twins);
            if best.len() == most {
                break;
            }
        }
    }
    best
}

/// The likeness is much the same half a line further up or down. So the start is moved to where there is least to see
/// above, between and below the two lines.
fn between(own: &[f32], top: usize, pitch: usize) -> usize {
    let edge = |at: usize| -> f32 {
        [at, at + pitch, at + 2 * pitch]
            .iter()
            .flat_map(|row| [row.wrapping_sub(1), *row])
            .map(|row| own.get(row).copied().unwrap_or(0.0))
            .sum()
    };
    let last = own.len() - 2 * pitch;
    (top.saturating_sub(pitch / 2)..=(top + pitch / 2).min(last)).min_by(|a, b| edge(*a).total_cmp(&edge(*b))).unwrap_or(top)
}

/// How bright the text of the two lines is, and what is behind it.
#[derive(Clone, Copy, Debug)]
pub struct Light {
    pub text: f32,
    pub ground: f32,
}

impl Light {
    /// From how bright on something can be text: this share of the text's brightness, or more over a bright scene.
    fn from(self, share: f32) -> f32 {
        (share * self.text).max(self.ground + ABOVE * (self.text - self.ground))
    }
    fn coloured(self, p: &[f32; 3]) -> bool {
        p[0].max(p[1]).max(p[2]) - white(p) > COLOUR * self.text
    }
}
/// How far above the ground something has to be to be text, on the way from the ground to the text.
const ABOVE: f32 = 0.4;

/// A pixel of a letter is bright in both lines, at the same place, and something bright behind only one of them doesn't
/// count.
pub fn light(picture: &Picture, twins: Twins) -> Light {
    let from = picture.width - (TAIL * twins.pitch).min(picture.width);
    let row = |at: usize| &picture.pixels[at * picture.width + from..(at + 1) * picture.width];
    let mut both: Vec<f32> = (twins.top..twins.top + twins.pitch)
        .flat_map(|at| row(at).iter().zip(row(at + twins.pitch)).map(|(a, b)| white(a).min(white(b))))
        .collect();
    both.sort_by(f32::total_cmp);
    let at = |percent: usize| both.get(both.len() * percent / 100).copied().unwrap_or(0.0).max(1e-3);
    Light { text: at(96), ground: at(50) }
}

/// How a line is made ready. Both are shares of the text's brightness: what is darker than `dark` goes away, and what
/// is brighter than `bright` is wholly text. The edges of the letters, in between, keep their shades.
#[derive(Clone, Copy, Debug)]
pub struct Ink {
    pub dark: f32,
    pub bright: f32,
    /// How high the line becomes, in pixels.
    pub height: usize,
}

/// More colour than this share of the text's brightness is not text.
const COLOUR: f32 = 60.0 / 255.0;
/// Empty paper around the line, which the text recognition needs.
const MARGIN: usize = 20;

/// How much each pixel of the line that starts at `top` is text, for its last `wide` pixels.
fn inked(picture: &Picture, (top, pitch): (usize, usize), wide: usize, light: Light, (dark, bright): (f32, f32)) -> Vec<f32> {
    let from = picture.width - wide;
    let dark = light.from(dark);
    let span = (bright * light.text - dark).max(0.02 * light.text);
    (top..top + pitch)
        .flat_map(|row| &picture.pixels[row * picture.width + from..(row + 1) * picture.width])
        .map(|p| if light.coloured(p) { 0.0 } else { ((white(p) - dark) / span).clamp(0.0, 1.0) })
        .collect()
}

/// What is text in both lines: their end, without the clutter that is only behind one of them.
fn in_both(picture: &Picture, pair: Twins, wide: usize, light: Light, ink: (f32, f32)) -> Vec<f32> {
    let one = |top: usize| inked(picture, (top, pair.pitch), wide, light, ink);
    let (upper, lower) = (one(pair.top), one(pair.top + pair.pitch));
    // The distance of the lines needs not be whole pixels. The lower one is moved to where it fits best.
    let moved = |by: f32| -> Vec<f32> {
        (0..pair.pitch * wide)
            .map(|i| {
                let y = ((i / wide) as f32 + by).clamp(0.0, (pair.pitch - 1) as f32);
                let (at, part) = (y as usize, y.fract());
                lower[at * wide + i % wide] * (1.0 - part) + lower[(at + 1).min(pair.pitch - 1) * wide + i % wide] * part
            })
            .collect()
    };
    let apart = |lower: &[f32]| upper.iter().zip(lower).map(|(a, b)| (a - b).powi(2)).sum::<f32>();
    let best = (-4..=4).map(|by| moved(by as f32 / 4.0)).map(|lower| (apart(&lower), lower)).min_by(|a, b| a.0.total_cmp(&b.0));
    let lower = best.map_or(lower, |(_, lower)| lower);
    upper.iter().zip(&lower).map(|(a, b)| a.min(*b)).collect()
}

/// The line that starts at `top`, black on white, with its width and height. `widest`: what the text recognition takes.
pub fn line(picture: &Picture, top: usize, pitch: usize, light: Light, ink: Ink, widest: usize) -> (Vec<u8>, usize, usize) {
    let wide = (LONGEST * pitch).min(picture.width);
    enlarged(&inked(picture, (top, pitch), wide, light, (ink.dark, ink.bright)), wide, pitch, ink.height, widest)
}

/// The end of the two lines like [`line`], as far as it is the same in both.
pub fn common_line(picture: &Picture, pair: Twins, light: Light, ink: Ink, widest: usize) -> (Vec<u8>, usize, usize) {
    let wide = (LONGEST * pair.pitch).min(picture.width);
    enlarged(&in_both(picture, pair, wide, light, (ink.dark, ink.bright)), wide, pair.pitch, ink.height, widest)
}

fn enlarged(small: &[f32], wide: usize, pitch: usize, height: usize, widest: usize) -> (Vec<u8>, usize, usize) {
    let scale = (height as f32 / pitch as f32).min((widest - 2 * MARGIN) as f32 / wide as f32);
    let (columns, rows) = (weights(wide, scale), weights(pitch, scale));
    let (width, height) = (columns.len() + 2 * MARGIN, rows.len() + 2 * MARGIN);
    // First across, then down.
    let across: Vec<f32> = small
        .chunks_exact(wide)
        .flat_map(|row| columns.iter().map(|c| c.iter().map(|(at, much)| row[*at] * much).sum::<f32>()))
        .collect();
    let mut out = vec![255u8; width * height];
    for (y, row) in rows.iter().enumerate() {
        let to = &mut out[(y + MARGIN) * width + MARGIN..][..columns.len()];
        for (x, to) in to.iter_mut().enumerate() {
            let much: f32 = row.iter().map(|(at, much)| across[at * columns.len() + x] * much).sum();
            *to = 255 - (much.clamp(0.0, 1.0) * 255.0) as u8;
        }
    }
    (out, width, height)
}

/// For each new pixel along one side: which old ones it is made of, and how much of each (bicubic).
fn weights(old: usize, scale: f32) -> Vec<[(usize, f32); 4]> {
    (0..((old as f32 * scale) as usize).max(1))
        .map(|i| {
            let at = (i as f32 + 0.5) / scale - 0.5;
            let (first, t) = (at.floor(), at - at.floor());
            let much = [
                ((-0.5 * t + 1.0) * t - 0.5) * t,
                (1.5 * t - 2.5) * t * t + 1.0,
                ((-1.5 * t + 2.0) * t + 0.5) * t,
                (0.5 * t - 0.5) * t * t,
            ];
            std::array::from_fn(|n| ((first + n as f32 - 1.0).clamp(0.0, (old - 1) as f32) as usize, much[n]))
        })
        .collect()
}

/// How much the picture speaks against `numbers`, the end of both lines: below 0 it agrees. None: it can't be right.
///
/// The text recognition can take one digit for another, and does so in both lines and each time, as they look the same
/// to it. But all letters are equally wide, so each one's place is known. Where a space belongs there must be nothing, which
/// tells a letter too few or too many. A digit has to look like the others that were read as the same, more than
/// like any that was read as another. And as every digit of a kind can be taken for the same other one, each also has to
/// look like the digit in [`DIGITS`] that it was read as. The answers are about the digit that does so the least.
pub fn doubts(picture: &Picture, pair: Twins, light: Light, numbers: &str) -> Option<Doubts> {
    let letters: Vec<char> = "Pos: ".chars().chain(numbers.chars()).rev().collect();
    let wide = (pair.pitch * (letters.len() + 3) * 5 / 8).min(picture.width);
    let ink = in_both(picture, pair, wide, light, (0.5, 0.95));
    let columns: Vec<f32> = (0..wide).map(|x| ink.iter().skip(x).step_by(wide).sum()).collect();
    let (end, letter) = grid(&columns, &letters, pair.pitch as f32)?;
    let inside = |nth: usize| {
        let left = end - (nth + 1) as f32 * letter;
        (1..8).map(|i| columns.get((left + i as f32 / 8.0 * letter).max(0.0) as usize).copied().unwrap_or(0.0)).sum::<f32>()
    };
    let mut full: Vec<f32> = (0..letters.len()).filter(|n| letters[*n].is_ascii_digit()).map(inside).collect();
    full.sort_by(f32::total_cmp);
    let full = full.get(full.len() / 2)?.max(1e-6);
    for (nth, c) in letters.iter().enumerate() {
        let much = inside(nth) / full;
        let right = match c {
            ' ' => much < EMPTY,
            '-' | '.' | ':' => (0.05..0.75).contains(&much),
            _ => much > 0.35,
        };
        if !right {
            return None;
        }
    }
    // Each digit's shape, brought to the same size.
    let mut shapes: Vec<(char, Vec<f32>)> = Vec::new();
    for (nth, c) in letters.iter().enumerate().filter(|(_, c)| c.is_ascii_digit()) {
        let left = end - (nth + 1) as f32 * letter;
        let shape: Vec<f32> = (0..pair.pitch)
            .flat_map(|y| (0..ACROSS).map(move |i| (y, left + (i as f32 + 0.5) / ACROSS as f32 * letter - 0.5)))
            .map(|(y, x)| {
                let (at, part) = (x.max(0.0) as usize, x.max(0.0).fract());
                let pixel = |x: usize| ink[y * wide + x.min(wide - 1)];
                pixel(at) * (1.0 - part) + pixel(at + 1) * part
            })
            .collect();
        shapes.push((*c, shape));
    }
    // From the top of the digits to their foot.
    let rows: Vec<f32> = (0..pair.pitch).map(|y| shapes.iter().map(|(_, s)| s[y * ACROSS..(y + 1) * ACROSS].iter().sum::<f32>()).sum()).collect();
    let most = rows.iter().copied().fold(0.0, f32::max);
    let (top, foot) = (rows.iter().position(|v| *v > 0.25 * most)?, rows.iter().rposition(|v| *v > 0.25 * most)? + 1);
    shapes.iter_mut().for_each(|(_, shape)| level_out(shape));
    let like = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f32>();
    // Where the digits are in their places is only known to about a dot. All of them are moved the same way, so a wrong one doesn't fit
    // better by it.
    let pixel = (ACROSS as f32 / letter, 13.0 / (foot - top) as f32);
    let digits: Vec<(char, Dots)> = DIGITS.iter().map(|(c, rows)| (*c, seen(rows, pixel))).collect();
    let fit = |by: (f32, f32)| -> (f32, Vec<(char, Vec<f32>)>) {
        let drawn: Vec<(char, Vec<f32>)> = digits.iter().map(|(c, dots)| (*c, drawn(dots, pair.pitch, (top as f32, foot as f32), by))).collect();
        let all = shapes.iter().map(|(c, shape)| drawn.iter().filter(|(d, _)| d == c).map(|(_, d)| like(d, shape)).fold(-1.0, f32::max)).sum();
        (all, drawn)
    };
    let best = |by: &mut dyn Iterator<Item = (f32, f32)>| by.map(|by| (fit(by), by)).max_by(|a, b| a.0 .0.total_cmp(&b.0 .0));
    let (_, (right, _)) = best(&mut [-1.0, -0.5, 0.0, 0.5, 1.0].iter().map(|x| (*x, 0.0)))?;
    let ((_, drawn), _) = best(&mut [-0.5, 0.0, 0.5].iter().map(|y| (right, *y)))?;
    // What the digits read as `c` look like together, without the one at `but`.
    let mean = |c: char, but: usize| {
        let mut sum = vec![0.0; pair.pitch * ACROSS];
        let mut count = 0;
        for (_, (_, shape)) in shapes.iter().enumerate().filter(|(i, (d, _))| *d == c && *i != but) {
            sum.iter_mut().zip(shape).for_each(|(s, v)| *s += v);
            count += 1;
        }
        level_out(&mut sum);
        (count > 0).then_some(sum)
    };
    let own: Vec<Option<f32>> = shapes.iter().enumerate().map(|(i, (c, shape))| mean(*c, i).map(|m| like(&m, shape))).collect();
    let mut usual: Vec<f32> = own.iter().flatten().copied().collect();
    usual.sort_by(f32::total_cmp);
    let usual = *usual.get(usual.len() / 4)?;
    let worst = shapes.iter().enumerate().zip(own).map(|((i, (c, shape)), own)| {
        let other = ('0'..='9').filter(|d| d != c).filter_map(|d| mean(d, i)).map(|m| like(&m, shape)).fold(0.0, f32::max);
        // The only one of its kind has nothing to be compared with. It must at least not look like one of the others.
        other - own.unwrap_or(usual - ALONE)
    });
    let among = worst.max_by(f32::total_cmp)?;
    let to_drawn = shapes.iter().map(|(c, shape)| {
        let best = |own: bool| drawn.iter().filter(|(d, _)| (d == c) == own).map(|(_, d)| like(d, shape)).fold(-1.0, f32::max);
        best(false) - best(true)
    });
    Some(Doubts { among, drawn: to_drawn.max_by(f32::total_cmp)? })
}

/// How much a digit looks more like another one: below 0 it doesn't.
#[derive(Clone, Copy, Debug)]
pub struct Doubts {
    /// Compared with the others in the same lines.
    pub among: f32,
    /// Compared with [`DIGITS`].
    pub drawn: f32,
}

/// How many dots a letter's place is wide where shapes are compared.
const ACROSS: usize = 12;
/// The digits as such letters look, drawn by hand for this, each in the whole place of a letter: # ink, + half as much.
const DIGITS: [(char, [&str; 13]); 10] = [
    ('0', [
        "....####....", "...######...", "..##+..+##..", "..##....##..", ".+#+....+#+.", ".+#++#+.+#+.", ".+#+###.+#+.",
        ".+#++#+.+#+.", ".+#+....+#+.", "..##....##..", "..##+..+##..", "...######...", "....####....",
    ]),
    ('1', [
        "...+##+.....", "..#####+....", "..##+##+....", ".....+#+....", ".....+#+....", ".....+#+....", ".....+#+....",
        ".....+#+....", ".....+#+....", ".....+#+....", ".....+#+....", "..#########.", "..#########.",
    ]),
    ('2', [
        "..+#####+...", ".+#######+..", "..#+...+##..", "........##+.", "........##+.", ".......+##..", ".......##+..",
        "......##+...", ".....##+....", "....##+.....", "..+##+......", ".+########+.", ".+########+.",
    ]),
    ('3', [
        "..+#####+...", "..########..", "..+....+##..", "........##..", ".......+##..", "....#####...", "....#####+..",
        ".......+##..", "........##+.", "........##+.", ".#+....+##..", ".+#######+..", "..+#####+...",
    ]),
    ('4', [
        "......+##...", "......###...", ".....####...", "....+#+##...", "....##.##...", "...##+.##...", "..+#+..##...",
        "..##...##...", ".##....##...", ".##########.", ".+++++###++.", ".......##...", ".......##...",
    ]),
    ('5', [
        "..#######...", "..#######...", "..##........", "..##........", "..##+++.....", "..#######...", "..++..+##+..",
        "........##+.", "........+#+.", "........+#+.", ".#+....+##..", ".+#######+..", "..+####+....",
    ]),
    ('6', [
        "....+####...", "...######+..", "..+##+......", "..#+........", ".+#+..+.....", ".+#+#####+..", ".+#######+..",
        ".+##+..+##+.", ".+#+....+#+.", "..#+....+#+.", "..##+..+##..", "...#######..", "....+###+...",
    ]),
    ('7', [
        ".+########+.", ".+########+.", "........##..", ".......+##..", ".......##+..", "......+##...", "......##+...",
        ".....+##....", ".....##+....", "....+##.....", "....##+.....", "...+##......", "...##+......",
    ]),
    ('8', [
        "...+####+...", "..+######+..", "..##+..+##..", "..##....##..", "..##+..+##..", "...######...", "..+######+..",
        "..##+..+##..", ".+#+....+#+.", ".+#+....+#+.", ".+##+..+##+.", "..+######+..", "...+####+...",
    ]),
    ('9', [
        "...+###+....", "..#######...", "..##+..+##..", ".+#+....+#..", ".+#+....+#+.", ".+##+..+##+.", "..+#######+.",
        "..+#####+#+.", ".....+..+#+.", "........+#..", "......+##+..", "..+######...", "...####+....",
    ]),
];
type Dots = [[f32; ACROSS]; 13];

/// One of [`DIGITS`] as a picture shows it whose pixels are `wide` dots wide and `high` dots high: small letters are blurred.
fn seen(rows: &[&str; 13], (wide, high): (f32, f32)) -> Dots {
    // How much of the pixel around dot `at` lies on the dot `from`.
    let part = |at: usize, from: usize, size: f32| {
        let (middle, half) = (at as f32 + 0.5, size.max(1.0) / 2.0);
        ((middle + half).min(from as f32 + 1.0) - (middle - half).max(from as f32)).max(0.0) / (2.0 * half)
    };
    let ink = |x: usize, y: usize| match rows[y].as_bytes()[x] {
        b'#' => 1.0,
        b'+' => 0.5,
        _ => 0.0,
    };
    let across: Dots = std::array::from_fn(|y| std::array::from_fn(|x| (0..ACROSS).map(|from| ink(from, y) * part(x, from, wide)).sum()));
    std::array::from_fn(|y| std::array::from_fn(|x| (0..13).map(|from| across[from][x] * part(y, from, high)).sum()))
}

/// The dots in the size of the shapes, from the first to the last row given, moved right and down by some dots.
fn drawn(dots: &Dots, down: usize, (top, foot): (f32, f32), (right, lower): (f32, f32)) -> Vec<f32> {
    let mut shape: Vec<f32> = (0..down)
        .flat_map(|y| (0..ACROSS).map(move |x| (x as f32 - right, (y as f32 + 0.5 - top) / (foot - top) * 13.0 - 0.5 - lower)))
        .map(|(x, y)| {
            let (left, up) = (x.floor(), y.floor());
            let at = |x: f32, y: f32| if x < 0.0 || y < 0.0 { 0.0 } else { dots.get(y as usize).and_then(|row| row.get(x as usize)).copied().unwrap_or(0.0) };
            let across = |y: f32| at(left, y) * (1.0 - x + left) + at(left + 1.0, y) * (x - left);
            across(up) * (1.0 - y + up) + across(up + 1.0) * (y - up)
        })
        .collect();
    level_out(&mut shape);
    shape
}
/// The ink in a space, against a digit's: something faint behind it is allowed.
const EMPTY: f32 = 0.12;
/// How much less than usual a digit that stands alone may look like the most similar other one.
const ALONE: f32 = 0.1;

/// Takes the mean away and makes the length 1, so that two shapes multiplied give how alike they are.
fn level_out(shape: &mut [f32]) {
    let mean = shape.iter().sum::<f32>() / shape.len().max(1) as f32;
    shape.iter_mut().for_each(|v| *v -= mean);
    let length = shape.iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-6);
    shape.iter_mut().for_each(|v| *v /= length);
}

/// Where the text ends, and how wide each letter is: so that there is the least ink between letters and in
/// the spaces. `letters` from the last to the first.
fn grid(columns: &[f32], letters: &[char], pitch: f32) -> Option<(f32, f32)> {
    let wide = columns.len() as f32;
    let at = |x: f32| {
        let (left, part) = (x.max(0.0) as usize, x.max(0.0).fract());
        let column = |x: usize| columns.get(x).copied().unwrap_or(0.0);
        column(left) * (1.0 - part) + column(left + 1) * part
    };
    let mut best = (f32::MAX, None);
    let mut letter = 0.54 * pitch;
    while letter < 0.62 * pitch {
        let mut end = wide - 0.6 * pitch;
        while end <= wide + 1.0 {
            if end - letter * letters.len() as f32 > 0.0 {
                let gaps: f32 = (1..=letters.len()).map(|n| at(end - n as f32 * letter - 0.5)).sum();
                let spaces: f32 = letters.iter().enumerate().filter(|(_, c)| **c == ' ')
                    .map(|(n, _)| (1..4).map(|i| at(end - (n as f32 + i as f32 / 4.0) * letter - 0.5)).sum::<f32>()).sum();
                // Nothing may stand after the end either.
                let after = at(end) + at(end + 1.0);
                if gaps + spaces + after < best.0 {
                    best = (gaps + spaces + after, Some((end, letter)));
                }
            }
            end += 0.25;
        }
        letter += 0.02;
    }
    best.1
}

#[cfg(test)]
mod tests {
    use super::*;

    // As wide and as close together as the game's, for the height.
    const WIDE: usize = ACROSS;
    const PITCH: usize = 21;

    /// Lines at the right edge, the digits as in [`DIGITS`], other letters as made-up blocks. `white` on `ground`.
    fn picture(lines: &[&str], white: f32, ground: impl Fn(usize, usize) -> f32) -> Picture {
        let (width, height) = (80 * WIDE, (lines.len() + 2) * PITCH);
        let mut pixels: Vec<[f32; 3]> = (0..width * height).map(|i| [ground(i % width, i / width); 3]).collect();
        for (row, line) in lines.iter().enumerate() {
            for (nth, c) in line.chars().rev().enumerate() {
                let n = c as usize;
                let digit = DIGITS.iter().find(|(d, _)| *d == c).map(|(_, rows)| seen(rows, (1.0, 1.0)));
                let part = |yes: bool| f32::from(u8::from(yes));
                let ink = |x: usize, y: usize| match c {
                    ' ' => 0.0,
                    '-' => part(y == 7 && (3..8).contains(&x)),
                    '.' => part(y > 10 && (5..7).contains(&x)),
                    ':' => part((y > 10 || y == 5) && (5..7).contains(&x)),
                    _ if digit.is_some() => digit.unwrap()[y][x],
                    _ => part((1..11).contains(&x) && !(x * n / 7 + y * n / 5).is_multiple_of(3)),
                };
                for (x, y) in (0..13).flat_map(|y| (0..WIDE).map(move |x| (x, y))) {
                    let pixel = &mut pixels[(5 + row * PITCH + 4 + y) * width + width - 3 - (nth + 1) * WIDE + x];
                    *pixel = pixel.map(|ground| ground + (white - ground) * ink(x, y));
                }
            }
        }
        Picture { pixels, width, height }
    }
    /// Each digit at least twice, as most of them are in a real position.
    const NUMBERS: &str = "12345678.9012km -9034567.8012km 4567.89m";
    fn lines(numbers: &str) -> Vec<String> {
        vec![
            "Client: MadeUpPlayer Id: 100000000001".into(), "Zone: TEST_Ship_200000000002 Pos: -3.25m 11.60m 4.08m".into(),
            format!("Zone: SolarSystem_300000000003 Pos: {numbers}"), format!("Zone: Root Pos: {numbers}"), "FPS 100.0 - 11.1ms [10.2ms]".into(),
        ]
    }
    fn drawn_as(white: f32, ground: impl Fn(usize, usize) -> f32) -> Picture {
        let all = lines(NUMBERS);
        picture(&all.iter().map(String::as_str).collect::<Vec<_>>(), white, ground)
    }
    fn fine(d: Option<Doubts>) -> bool {
        d.is_some_and(|d| d.among < 0.03 && d.drawn < -0.02)
    }

    #[test]
    fn finds_the_two_lines_that_end_the_same() {
        // In ordinary brightness and in HDR's, over darkness, an even shade and upright stripes.
        for white in [1.0, 2.2] {
            for ground in [|_: usize, _: usize| 0.0, |x: usize, y: usize| (x + y) as f32 / 4000.0, |x: usize, _: usize| (x / 9 % 3) as f32 * 0.15] {
                let picture = drawn_as(white, ground);
                let pair = twins(&picture, 3)[0];
                assert_eq!(pair.pitch, PITCH);
                assert!(pair.top.abs_diff(5 + 2 * PITCH) <= 4, "{pair:?}");
                let light = light(&picture, pair);
                assert!((light.text - white).abs() < 0.01 && light.ground < 0.4);
                assert!(fine(doubts(&picture, pair, light, NUMBERS)), "{:?}", doubts(&picture, pair, light, NUMBERS));
            }
        }
    }

    #[test]
    fn finds_nothing_where_nothing_is() {
        for ground in [|_: usize, _: usize| 0.0, |_: usize, _: usize| 5.0, |x: usize, y: usize| (x + 2 * y) as f32 / 2000.0] {
            assert_eq!(twins(&picture(&[], 1.0, ground), 3), []);
        }
        assert_eq!(twins(&Picture { pixels: Vec::new(), width: 0, height: 0 }, 3), []);
        assert_eq!(twins(&Picture { pixels: vec![[1.0; 3]; 10], width: 10, height: 1 }, 3), []);
    }

    /// What recognition can get wrong in both lines at once, and every time.
    #[test]
    fn the_picture_refuses_wrong_numbers() {
        let picture = drawn_as(1.0, |_, _| 0.05);
        let pair = twins(&picture, 1)[0];
        let light = light(&picture, pair);
        let refused = |text: &str| assert!(!fine(doubts(&picture, pair, light, text)), "{text}");
        for (at, is) in NUMBERS.char_indices().filter(|(_, c)| c.is_ascii_digit() || *c == '-') {
            let with = |new: &str| [&NUMBERS[..at], new, &NUMBERS[at + 1..]].concat();
            refused(&with("")); // One lost.
            refused(&with(&format!("{is}{is}"))); // One too many.
            for other in ('0'..='9').filter(|c| is != '-' && *c != is) {
                refused(&with(&other.to_string()));
                refused(&NUMBERS.replace(is, &other.to_string())); // All of a kind taken for another.
            }
        }
        for nothing in ["", " ", "1m", "k", "99999999999999999999999999999999999999999999999999999999999999999999999999999999999999999"] {
            refused(nothing);
        }
        assert!(fine(doubts(&picture, pair, light, NUMBERS)));
    }

    #[test]
    fn makes_a_line_black_on_white() {
        let picture = drawn_as(1.0, |_, _| 0.3);
        let pair = twins(&picture, 1)[0];
        let ink = Ink { dark: 0.47, bright: 0.94, height: 78 };
        let (pixels, width, height) = line(&picture, pair.top, pair.pitch, light(&picture, pair), ink, 10_000);
        assert_eq!(pixels.len(), width * height);
        assert_eq!(height, 77 + 1 + 2 * MARGIN);
        assert!(pixels.contains(&0) && pixels[..width * MARGIN].iter().all(|v| *v == 255));
        // Never wider than the text recognition takes.
        assert!(line(&picture, pair.top, pair.pitch, light(&picture, pair), ink, 1000).1 <= 1000);
    }
}
