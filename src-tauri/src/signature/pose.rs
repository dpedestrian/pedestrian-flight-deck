//! Where the tag lies in the picture: eight numbers that take units of the tag to pixels, with perspective.
//! x = (a u + b v + c) / (g u + h v + 1), y = (d u + e v + f) / (g u + h v + 1).

pub type Pose = [f32; 8];

/// Upright, with (0, 0) at (x, y) and `size` pixels for each unit.
pub fn upright(x: f32, y: f32, size: f32) -> Pose {
    [size, 0.0, x, 0.0, size, y, 0.0, 0.0]
}

pub fn apply(p: &Pose, u: f32, v: f32) -> (f32, f32) {
    let w = p[6] * u + p[7] * v + 1.0;
    ((p[0] * u + p[1] * v + p[2]) / w, (p[3] * u + p[4] * v + p[5]) / w)
}
