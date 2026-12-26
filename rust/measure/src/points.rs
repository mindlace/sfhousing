/// A building's points in its frame: metres from its origin and above its ground.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Points {
    pub xyz: Vec<[f32; 3]>,
    /// Whether the survey calls the point noise, one a point.
    pub noise: Vec<bool>,
}

impl Points {
    /// What the points take in memory.
    pub fn bytes(&self) -> usize {
        size_of_val(self.xyz.as_slice()) + size_of_val(self.noise.as_slice())
    }

    pub fn without_noise(&self) -> Points {
        let xyz: Vec<[f32; 3]> = self
            .xyz
            .iter()
            .zip(&self.noise)
            .filter(|(_, noise)| !**noise)
            .map(|(at, _)| *at)
            .collect();
        let noise = vec![false; xyz.len()];
        Points { xyz, noise }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn noise_is_left_out_and_the_rest_keeps_its_order() {
        let points = Points {
            xyz: vec![[1.0, 0.0, 0.0], [2.0, 0.0, 0.0], [3.0, 0.0, 0.0]],
            noise: vec![false, true, false],
        };
        assert_eq!(points.bytes(), 3 * 12 + 3);
        let kept = points.without_noise();
        assert_eq!(kept.xyz, [[1.0, 0.0, 0.0], [3.0, 0.0, 0.0]]);
        assert_eq!(kept.noise, [false, false]);
    }
}
