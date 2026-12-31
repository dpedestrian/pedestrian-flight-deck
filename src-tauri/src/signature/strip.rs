//! The part of the plate where the digits stand, brought to one size and one brightness.

use super::net::{COLS, LEFT, ROWS, STEP};
use super::pose::{apply, Pose};
use super::shape::TEXT_MIDDLE;

/// Pixels as they come: four bytes each, red, green, blue and one that isn't used.
#[derive(Clone, Copy)]
pub struct Pixels<'a> {
    pub rgba: &'a [u8],
    pub width: usize,
    pub height: usize,
}

impl Pixels<'_> {
    /// The colour at a point between pixels. Their middles lie at .5. Outside, the nearest pixel counts.
    pub fn at(&self, x: f32, y: f32) -> [f32; 3] {
        let x = (x - 0.5).clamp(0.0, self.width as f32 - 1.0);
        let y = (y - 0.5).clamp(0.0, self.height as f32 - 1.0);
        let (ix, iy) = (x as usize, y as usize);
        let (ax, ay) = (x - ix as f32, y - iy as f32);
        let (jx, jy) = ((ix + 1).min(self.width - 1), (iy + 1).min(self.height - 1));
        let p = |x: usize, y: usize, k: usize| f32::from(self.rgba[(y * self.width + x) * 4 + k]);
        [0, 1, 2].map(|k| (p(ix, iy, k) * (1.0 - ax) + p(jx, iy, k) * ax) * (1.0 - ay) + (p(ix, jy, k) * (1.0 - ax) + p(jx, jy, k) * ax) * ay)
    }
}

/// Rows of brightness, 0 the plate and 1 the digits, about. Then rows of colour, as blue against red, 0 the colour of
/// what is brightest. A rock is often bluer than the digits. Also how far apart plate and digits are, of 255.
pub fn cut(pixels: &Pixels, pose: &Pose) -> (Vec<f32>, f32) {
    let mut strip = Vec::with_capacity(2 * ROWS * COLS);
    let mut hue = Vec::with_capacity(ROWS * COLS);
    for row in 0..ROWS {
        let v = TEXT_MIDDLE + (row as f32 + 0.5 - ROWS as f32 / 2.0) * STEP;
        for col in 0..COLS {
            let (x, y) = apply(pose, LEFT + (col as f32 + 0.5) * STEP, v);
            let c = pixels.at(x, y);
            strip.push((c[0] + c[1] + c[2]) / 3.0);
            hue.push(c[2] - c[0]);
        }
    }
    // Only where the first four characters stand for sure: what lies beside the plate must not set the scale.
    let mut sure: Vec<f32> = (0..ROWS).flat_map(|r| strip[r * COLS + 8..r * COLS + 60].iter().copied()).collect();
    sure.sort_by(f32::total_cmp);
    let (low, high) = (sure[sure.len() * 35 / 100], sure[sure.len() * 97 / 100]);
    let far = (high - low).max(6.0);
    let ink = |i: &usize| (8..60).contains(&(i % COLS)) && strip[*i] >= high;
    let (sum, n) = (0..strip.len()).filter(ink).fold((0.0, 0.0), |(s, n), i| (s + hue[i], n + 1.0));
    let own: f32 = if n > 0.0 { sum / n } else { 0.0 };
    strip.iter_mut().for_each(|v| *v = ((*v - low) / far).clamp(-1.0, 1.6));
    strip.extend(hue.iter().map(|h| ((h - own) / far).clamp(-1.5, 1.5)));
    (strip, high - low)
}
