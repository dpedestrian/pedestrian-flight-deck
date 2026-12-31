//! From what the networks say to a number, or to the reason why there is none.

use super::net::{COLS, COMMA, COVERED, KINDS, LEFT, NOTHING, STEP};
use super::shape::TEXT_LEFT;

/// What the settings are for is said where they are used. Chosen on drawn tags, never on real ones.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Every network must be this sure of every digit.
    pub sure: f32,
    /// And this sure of the comma. It has one place where it can be, so less will do.
    pub comma: f32,
    /// And no column between the characters may look this much like another one.
    pub stray: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Why {
    /// No digits to speak of.
    Nothing,
    /// Something lies over or behind them.
    Covered,
    Unsure,
}

/// One character: its kind, its column, and how sure the least sure network is.
#[derive(Clone, Copy, Debug)]
pub struct Mark {
    pub kind: usize,
    pub col: f32,
    pub sure: f32,
}

/// The characters in the order they stand, judged on the networks' mean, and the most that any other column holds.
pub fn marks(all: &[Vec<f32>]) -> (Vec<Mark>, f32) {
    let mean = |k: usize, x: usize| all.iter().map(|p| p[k * COLS + x]).sum::<f32>() / all.len() as f32;
    let something: Vec<f32> = (0..COLS).map(|x| 1.0 - mean(NOTHING, x)).collect();
    let mut out: Vec<Mark> = Vec::new();
    let mut taken = [false; COLS];
    let mut x = 0;
    while x < COLS {
        if something[x] < 0.5 {
            x += 1;
            continue;
        }
        // A character is a run of columns that agree on its kind.
        let kind = best(&mean, x);
        let first = x;
        while x < COLS && something[x] >= 0.5 && best(&mean, x) == kind {
            x += 1;
        }
        let peak = (first..x).max_by(|a, b| mean(kind, *a).total_cmp(&mean(kind, *b))).unwrap_or(first);
        // Each network may see it one column further left or right.
        let near = peak.saturating_sub(1)..(peak + 2).min(COLS);
        let sure = all.iter().map(|p| near.clone().map(|c| p[kind * COLS + c]).fold(0.0, f32::max)).fold(1.0, f32::min);
        out.push(Mark { kind, col: (first + x - 1) as f32 / 2.0, sure });
        for t in &mut taken[first.saturating_sub(2)..(x + 2).min(COLS)] {
            *t = true;
        }
    }
    let stray = (0..COLS).filter(|x| !taken[*x]).map(|x| something[x]).fold(0.0, f32::max);
    (out, stray)
}

fn best(mean: &impl Fn(usize, usize) -> f32, x: usize) -> usize {
    (0..KINDS).filter(|k| *k != NOTHING).max_by(|a, b| mean(*a, x).total_cmp(&mean(*b, x))).unwrap_or(COVERED)
}

/// The number, or why not. It must have four to six digits and a comma before the last three, all at their places.
pub fn number(all: &[Vec<f32>], limits: &Limits) -> Result<u32, Why> {
    let (marks, stray) = marks(all);
    let digits = marks.iter().filter(|m| m.kind < COMMA).count();
    if digits + marks.iter().filter(|m| m.kind == COVERED).count() < 2 {
        return Err(Why::Nothing);
    }
    if marks.iter().any(|m| m.kind == COVERED) {
        return Err(Why::Covered);
    }
    let commas: Vec<usize> = (0..marks.len()).filter(|i| marks[*i].kind == COMMA).collect();
    let right = (4..=6).contains(&digits) && commas == [marks.len().wrapping_sub(4)];
    if !right || stray > limits.stray || marks.iter().any(|m| m.sure < if m.kind == COMMA { limits.comma } else { limits.sure }) {
        return Err(Why::Unsure);
    }
    // A digit that nobody saw leaves a gap: at the front, or between two others.
    let at = |m: &Mark| LEFT + (m.col + 0.5) * STEP;
    if !(TEXT_LEFT - 1.0..TEXT_LEFT + 6.2).contains(&at(&marks[0])) {
        return Err(Why::Unsure);
    }
    let gaps: Vec<f32> = marks.windows(2).map(|w| at(&w[1]) - at(&w[0])).collect();
    let fits = marks.windows(2).zip(&gaps).all(|(pair, gap)| {
        let most = if pair.iter().any(|m| m.kind == COMMA) { 9.5 } else { 13.5 };
        (2.0..most).contains(gap)
    });
    // No number starts with a 0, so one of the digits is misread.
    if !fits || marks[0].kind == 0 {
        return Err(Why::Unsure);
    }
    Ok(marks.iter().filter(|m| m.kind < COMMA).fold(0, |n, m| n * 10 + m.kind as u32))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: Limits = Limits { sure: 0.97, comma: 0.8, stray: 0.15 };

    /// What a network would say to these characters, at columns that fit to the tag.
    fn said(text: &str, sure: f32) -> Vec<f32> {
        let mut out = vec![0.0; KINDS * COLS];
        out[NOTHING * COLS..(NOTHING + 1) * COLS].fill(1.0);
        let mut x = ((TEXT_LEFT + 3.0 - LEFT) / STEP) as usize;
        for c in text.chars() {
            let kind = match c {
                ',' => COMMA,
                '?' => COVERED,
                _ => c.to_digit(10).unwrap() as usize,
            };
            out[kind * COLS + x] = sure;
            out[NOTHING * COLS + x] = 1.0 - sure;
            x += 9;
        }
        out
    }

    #[test]
    fn only_whole_numbers_count() {
        for (text, number) in [("4,300", 4300), ("16,000", 16000), ("119,282", 119_282)] {
            assert_eq!(super::number(&[said(text, 1.0)], &LIMITS), Ok(number));
        }
        for text in ["0,100", "300", "4300", "43,00", "4,3000", "1,234,567", "4,30,0"] {
            assert!(super::number(&[said(text, 1.0)], &LIMITS).is_err(), "{text}");
        }
        assert_eq!(super::number(&[said("4,3?0", 1.0)], &LIMITS), Err(Why::Covered));
        assert_eq!(super::number(&[said("", 1.0)], &LIMITS), Err(Why::Nothing));
    }

    #[test]
    fn all_networks_must_agree() {
        assert_eq!(super::number(&[said("4,300", 1.0), said("4,300", 0.96)], &LIMITS), Err(Why::Unsure));
        assert_eq!(super::number(&[said("4,300", 1.0), said("4,800", 1.0)], &LIMITS), Err(Why::Unsure));
    }
}
