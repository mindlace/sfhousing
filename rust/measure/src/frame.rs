/// A building's own frame: metres from an origin in EPSG:7131, +x turned `angle_deg` degrees
/// anticlockwise from east.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub origin: [f64; 2],
    pub angle_deg: f64,
}

impl Frame {
    /// A place in EPSG:7131, in the frame.
    pub fn to_local(&self, map: [f64; 2]) -> [f64; 2] {
        let (sin, cos) = self.angle_deg.to_radians().sin_cos();
        let (x, y) = (map[0] - self.origin[0], map[1] - self.origin[1]);
        [x * cos + y * sin, y * cos - x * sin]
    }

    /// A place in the frame, in EPSG:7131.
    pub fn to_map(&self, local: [f64; 2]) -> [f64; 2] {
        let (sin, cos) = self.angle_deg.to_radians().sin_cos();
        let [x, y] = local;
        [
            x * cos - y * sin + self.origin[0],
            x * sin + y * cos + self.origin[1],
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apart(a: [f64; 2], b: [f64; 2]) -> f64 {
        (a[0] - b[0]).hypot(a[1] - b[1])
    }

    #[test]
    fn a_frame_goes_there_and_back() {
        let frame = Frame {
            origin: [52815.0, 28415.0],
            angle_deg: 44.9,
        };
        for p in [[0.0, 0.0], [31.5, -12.25], [-204.0, 99.75]] {
            assert!(apart(frame.to_local(frame.to_map(p)), p) < 1e-9);
        }
        let (sin, cos) = 44.9_f64.to_radians().sin_cos();
        let ahead = [frame.origin[0] + cos, frame.origin[1] + sin];
        assert!(apart(frame.to_local(ahead), [1.0, 0.0]) < 1e-9);
    }
}
