//! Small networks that say, for every place along the strip of digits, which character stands there. Trained only on
//! tags drawn for it, with free fonts. Several of them, trained apart, have to agree.

/// The strip: so many rows and columns, `STEP` units apart, from `LEFT` on.
pub const ROWS: usize = 32;
pub const COLS: usize = 112;
/// Planes of the strip: brightness, and colour.
pub const LAYERS: usize = 2;
pub const STEP: f32 = 0.75;
pub const LEFT: f32 = 14.0;
/// 0 to 9, the comma, "something is there but it can't be read", and nothing.
pub const KINDS: usize = 13;
pub const COMMA: usize = 10;
pub const COVERED: usize = 11;
pub const NOTHING: usize = 12;

/// Channels of the layers, and the width of the third one's window.
pub const A: usize = 10;
pub const B: usize = 16;
pub const C: usize = 40;
pub const WIDE: usize = 9;
const LOW: usize = ROWS / 4;

/// Numbers in one network: weights, then offsets, layer by layer.
pub const SIZES: [usize; 8] = [A * LAYERS * 25, A, A * B * 9, B, B * C * LOW * WIDE, C, C * KINDS, KINDS];
pub const SIZE: usize = SIZES[0] + SIZES[1] + SIZES[2] + SIZES[3] + SIZES[4] + SIZES[5] + SIZES[6] + SIZES[7];

/// One layer of windows over a plane `rows` high: adds up in `out`, `out_rows` high. `pad` above and below; the
/// sides are always padded, so that every layer keeps the strip's columns.
#[allow(clippy::too_many_arguments)]
fn windows(input: &[f32], ins: usize, rows: usize, weights: &[f32], offsets: &[f32], high: usize, wide: usize, pad: usize, out: &mut [f32]) {
    let outs = offsets.len();
    let out_rows = rows + 2 * pad + 1 - high;
    let side = wide / 2;
    for o in 0..outs {
        for y in 0..out_rows {
            let line = &mut out[(o * out_rows + y) * COLS..][..COLS];
            line.fill(offsets[o]);
            for i in 0..ins {
                for ky in 0..high {
                    let from = y + ky;
                    if from < pad || from - pad >= rows {
                        continue;
                    }
                    let source = &input[(i * rows + from - pad) * COLS..][..COLS];
                    for kx in 0..wide {
                        let w = weights[((o * ins + i) * high + ky) * wide + kx];
                        // out[x] += w * source[x + kx - side], as far as both are inside.
                        let (to, at) = (side.saturating_sub(kx), kx.saturating_sub(side));
                        let n = COLS - to - at;
                        for (a, b) in line[to..to + n].iter_mut().zip(&source[at..at + n]) {
                            *a += w * b;
                        }
                    }
                }
            }
        }
    }
}

/// Cuts below zero and keeps the larger of two rows.
fn halve(input: &[f32], channels: usize, rows: usize, out: &mut [f32]) {
    for c in 0..channels {
        for y in 0..rows / 2 {
            let (a, b) = (&input[(c * rows + 2 * y) * COLS..][..COLS], &input[(c * rows + 2 * y + 1) * COLS..][..COLS]);
            for ((o, a), b) in out[(c * rows / 2 + y) * COLS..][..COLS].iter_mut().zip(a).zip(b) {
                *o = a.max(*b).max(0.0);
            }
        }
    }
}

/// How likely each kind is at each column: `KINDS` rows of `COLS`.
pub fn run(weights: &[f32], strip: &[f32]) -> Vec<f32> {
    let mut parts = [&weights[..0]; 8];
    let mut at = 0;
    for (part, size) in parts.iter_mut().zip(SIZES) {
        *part = &weights[at..at + size];
        at += size;
    }
    let mut a = vec![0.0; A * ROWS * COLS];
    windows(strip, LAYERS, ROWS, parts[0], parts[1], 5, 5, 2, &mut a);
    let mut a2 = vec![0.0; A * ROWS / 2 * COLS];
    halve(&a, A, ROWS, &mut a2);
    let mut b = vec![0.0; B * ROWS / 2 * COLS];
    windows(&a2, A, ROWS / 2, parts[2], parts[3], 3, 3, 1, &mut b);
    let mut b2 = vec![0.0; B * LOW * COLS];
    halve(&b, B, ROWS / 2, &mut b2);
    let mut c = vec![0.0; C * COLS];
    windows(&b2, B, LOW, parts[4], parts[5], LOW, WIDE, 0, &mut c);
    c.iter_mut().for_each(|v| *v = v.max(0.0));
    let mut d = vec![0.0; KINDS * COLS];
    windows(&c, C, 1, parts[6], parts[7], 1, 1, 0, &mut d);
    for x in 0..COLS {
        let top = (0..KINDS).map(|k| d[k * COLS + x]).fold(f32::MIN, f32::max);
        let sum: f32 = (0..KINDS).map(|k| (d[k * COLS + x] - top).exp()).sum();
        for k in 0..KINDS {
            d[k * COLS + x] = (d[k * COLS + x] - top).exp() / sum;
        }
    }
    d
}
