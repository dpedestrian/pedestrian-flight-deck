//! Finds the tag by the shape of its pin, in any colour.

use super::pose::{upright, Pose};
use super::shape::{pin, PIN_HIGH, PIN_WIDE};
use super::strip::Pixels;

/// Sizes that are tried, against a tag of a picture 2160 pixels high that is as large as those measured.
const SIZES: [f32; 5] = [0.84, 0.92, 1.0, 1.09, 1.19];
/// The first look is this coarse, in units.
const COARSE: f32 = 2.0;
/// How many places of the first look are looked at closely.
const CLOSE: usize = 6;
/// A place of the first look that is less like a pin than this is none.
const LIKE: f32 = 0.45;

/// The pin as brightness: 1 inside and 0 outside, with an edge as soft as the steps between the points.
pub struct Stencil {
    points: Vec<(f32, f32, f32)>, // u, v, brightness with the mean taken off and a length of 1 over all.
    across: usize,
}

impl Stencil {
    pub fn new(step: f32) -> Self {
        let (nu, nv) = ((PIN_WIDE / step) as i32, (PIN_HIGH / step) as i32);
        let mut points = Vec::new();
        for j in -nv..=nv {
            for i in -nu..=nu {
                let (u, v) = (i as f32 * step, j as f32 * step);
                points.push((u, v, (0.5 - pin(u, v) / step).clamp(0.0, 1.0)));
            }
        }
        let mean = points.iter().map(|p| p.2).sum::<f32>() / points.len() as f32;
        let long = points.iter().map(|p| (p.2 - mean).powi(2)).sum::<f32>().sqrt();
        points.iter_mut().for_each(|p| p.2 = (p.2 - mean) / long);
        Stencil { points, across: 2 * nu as usize + 1 }
    }

    /// How much the picture looks like the pin there: 1 is alike, 0 has nothing to do with it.
    pub fn like(&self, value: impl Fn(f32, f32) -> f32) -> f32 {
        let (mut sum, mut squares, mut both) = (0.0f32, 0.0f32, 0.0f32);
        for &(u, v, t) in &self.points {
            let g = value(u, v);
            sum += g;
            squares += g * g;
            both += g * t;
        }
        let n = self.points.len() as f32;
        let spread = squares - sum * sum / n;
        // A patch of nearly one colour has no shape to speak of.
        if spread < n * 9.0 { 0.0 } else { both / spread.sqrt() }
    }
}

/// Which light the pin stands out in: the brightest channel, or how colourful it is. Grey rocks don't show in the second.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Light {
    Bright,
    Colourful,
}
pub fn light(c: [f32; 3], light: Light) -> f32 {
    let top = c[0].max(c[1]).max(c[2]);
    if light == Light::Bright { top } else { top - c[0].min(c[1]).min(c[2]) }
}

#[derive(Clone, Copy, Debug)]
pub struct Found {
    pub pose: Pose,
    pub like: f32,
}

/// Where to look for the pin's middle, in pixels: left, top, right, bottom.
pub type Area = [f32; 4];

/// The places most like the pin, best first. `size`: pixels for each unit of the tag, as expected.
pub fn pins(pixels: &Pixels, area: Area, size: f32) -> Vec<Found> {
    let rough = Stencil::new(COARSE);
    let mut spots: Vec<(f32, f32, f32, f32, Light)> = Vec::new();
    for own in SIZES.map(|s| s * size) {
        // The picture in steps of the stencil, so that both fit point on point.
        let step = COARSE * own;
        let (nu, nv) = (rough.across / 2, rough.points.len() / rough.across / 2);
        let (left, top) = (area[0] - nu as f32 * step, area[1] - nv as f32 * step);
        let across = ((area[2] - area[0]) / step).max(0.0) as usize + 1;
        let down = ((area[3] - area[1]) / step).max(0.0) as usize + 1;
        let (w, h) = (across + 2 * nu, down + 2 * nv);
        // The mean of four points for each step, as a coarse look at fine lines would miss them otherwise.
        let quarter = step / 4.0;
        let plane: Vec<[f32; 3]> = (0..w * h).map(|i| {
            let (x, y) = (left + (i % w) as f32 * step, top + (i / w) as f32 * step);
            let four = [(-quarter, -quarter), (quarter, -quarter), (-quarter, quarter), (quarter, quarter)].map(|(a, b)| pixels.at(x + a, y + b));
            [0, 1, 2].map(|k| (four[0][k] + four[1][k] + four[2][k] + four[3][k]) / 4.0)
        }).collect();
        for kind in [Light::Bright, Light::Colourful] {
            let values: Vec<f32> = plane.iter().map(|c| light(*c, kind)).collect();
            for y in 0..down {
                for x in 0..across {
                    let like = rows(&rough, &values, w, x, y);
                    if like > LIKE {
                        spots.push((like, left + (x + nu) as f32 * step, top + (y + nv) as f32 * step, own, kind));
                    }
                }
            }
        }
    }
    spots.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut picked: Vec<(f32, f32, f32, f32, Light)> = Vec::new();
    for s in spots {
        if picked.len() == CLOSE {
            break;
        }
        if picked.iter().all(|p| (p.1 - s.1).hypot(p.2 - s.2) > 5.0 * size) {
            picked.push(s);
        }
    }
    let fine = Stencil::new(1.0);
    let mut found: Vec<Found> = picked.into_iter().map(|(_, x, y, own, kind)| closer(pixels, &fine, x, y, own, kind)).collect();
    found.sort_by(|a, b| b.like.total_cmp(&a.like));
    found
}

/// `Stencil::like` over a plane whose steps are those of the stencil.
fn rows(stencil: &Stencil, values: &[f32], w: usize, x: usize, y: usize) -> f32 {
    let (mut sum, mut squares, mut both) = (0.0f32, 0.0f32, 0.0f32);
    for (row, points) in stencil.points.chunks_exact(stencil.across).enumerate() {
        let line = &values[(y + row) * w + x..][..stencil.across];
        for (g, p) in line.iter().zip(points) {
            sum += g;
            squares += g * g;
            both += g * p.2;
        }
    }
    let n = stencil.points.len() as f32;
    let spread = squares - sum * sum / n;
    if spread < n * 9.0 { 0.0 } else { both / spread.sqrt() }
}

/// Moves and sizes the stencil in ever smaller steps, as long as that makes it more alike.
fn closer(pixels: &Pixels, stencil: &Stencil, x: f32, y: f32, size: f32, first: Light) -> Found {
    let like = |p: &[f32; 3], kind: Light| stencil.like(|u, v| light(pixels.at(p[0] + u * p[2], p[1] + v * p[2]), kind));
    let mut kind = first;
    let mut at = [x, y, size];
    let mut best = like(&at, kind);
    let mut step = [size, size, 0.05 * size];
    for _ in 0..5 {
        for _ in 0..3 {
            let before = best;
            for k in 0..3 {
                for way in [-1.0, 1.0] {
                    let mut next = at;
                    next[k] += way * step[k];
                    let now = like(&next, kind);
                    if now > best {
                        (best, at) = (now, next);
                    }
                }
            }
            if best == before {
                break;
            }
        }
        step.iter_mut().for_each(|s| *s /= 2.0);
        let other = if kind == Light::Bright { Light::Colourful } else { Light::Bright };
        let now = like(&at, other);
        if now > best {
            (best, kind) = (now, other);
        }
    }
    Found { pose: upright(at[0], at[1], at[2]), like: best }
}
