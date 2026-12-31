//! The shape of the tag, in units of one pixel of a picture 2160 pixels high. (0, 0) is the middle of the pin's
//! axis at half the height of the plate; u goes right, v down. Measured by eye from real pictures.

/// Where the first digit starts, and the middle of the digits' height.
pub const TEXT_LEFT: f32 = 22.5;
pub const TEXT_MIDDLE: f32 = 0.5;
/// The pin fits into this box.
pub const PIN_WIDE: f32 = 14.0;
pub const PIN_HIGH: f32 = 15.0;

fn ellipse(u: f32, v: f32, ru: f32, rv: f32) -> f32 {
    ((u / ru).hypot(v / rv) - 1.0) * ru.min(rv)
}

/// How far a point is outside the pin, about: a drop with a hole, over a flat ring that is open at the top.
pub fn pin(u: f32, v: f32) -> f32 {
    const R: f32 = 7.2;
    const MIDDLE: f32 = -6.8;
    const TIP: f32 = 4.8;
    let u = u.abs();
    let (y, long) = (v - MIDDLE, TIP - MIDDLE);
    // The round top, and the straight sides that touch it and meet in the tip.
    let sin = R / long;
    let cos = (1.0 - sin * sin).sqrt();
    let drop = if y > R * sin { u * cos + (y - long) * sin } else { u.hypot(y) - R };
    let drop = drop.max(3.1 - u.hypot(y));
    let ring = ellipse(u, v - 9.3, 12.3, 3.8).max(-ellipse(u, v - 6.0, 4.0, 3.4));
    drop.min(ring)
}
