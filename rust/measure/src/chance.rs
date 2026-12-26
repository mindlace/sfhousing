//! The numbers numpy draws from `np.random.default_rng(1)`, in its order.
//!
//! The scores in the shape files were measured on samples drawn so. With the same samples a model's
//! errors are the same here, where others would move each by millimetres.

/// PCG64 as numpy has it (XSL RR 128/64).
pub(crate) struct Chance {
    state: u128,
    /// The upper half of a number whose lower half was given.
    half: Option<u32>,
}

/// What numpy's seed 1 gives.
const FIRST_STATE: u128 = 207833532711051698738587646355624148094;
const STEP: u128 = 194290289479364712180083596243593368443;
const TIMES: u128 = 0x2360_ed05_1fc6_5da4_4385_df64_9fcc_f645;

impl Chance {
    pub(crate) fn new() -> Chance {
        Chance {
            state: FIRST_STATE,
            half: None,
        }
    }

    fn next(&mut self) -> u64 {
        self.state = self.state.wrapping_mul(TIMES).wrapping_add(STEP);
        let folded = (self.state >> 64) as u64 ^ self.state as u64;
        folded.rotate_right((self.state >> 122) as u32)
    }

    fn next_half(&mut self) -> u32 {
        self.half.take().unwrap_or_else(|| {
            let whole = self.next();
            self.half = Some((whole >> 32) as u32);
            whole as u32
        })
    }

    /// From 0 up to 1, as `random()`.
    pub(crate) fn share(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }

    /// A whole number under `count`, each as likely (Lemire's way).
    fn under(&mut self, count: u32) -> u32 {
        let unfair = count.wrapping_neg() % count;
        loop {
            let product = u64::from(self.next_half()) * u64::from(count);
            if product as u32 >= unfair {
                return (product >> 32) as u32;
            }
        }
    }

    /// `most` of the values with none twice, as `choice(values, most, replace=False)`; all of them,
    /// and nothing drawn, when there are no more than that.
    ///
    /// numpy goes another way for under a fiftieth of more than 10,000, or of 10,000 and fewer. Then
    /// this choice is as fair and not the same; no building has so many points.
    pub(crate) fn at_most<T>(&mut self, mut values: Vec<T>, most: usize) -> Vec<T> {
        if values.len() <= most {
            return values;
        }
        let left = values.len() - most;
        for last in (left.max(1)..values.len()).rev() {
            let count = u32::try_from(last + 1).expect("fewer points than a u32 counts");
            values.swap(last, self.under(count) as usize);
        }
        values.split_off(left)
    }

    /// `count` places in the list of weights, each as likely as its weight says, as
    /// `choice(len, count, p=weights / sum)`. Some weight has to be over 0.
    pub(crate) fn weighted(&mut self, weights: &[f64], count: usize) -> Vec<u32> {
        let whole = sum_as_numpy(weights);
        let mut sum = 0.0;
        let mut up_to: Vec<f64> = weights
            .iter()
            .map(|weight| {
                sum += weight / whole;
                sum
            })
            .collect();
        for share in &mut up_to {
            *share /= sum;
        }
        let place = |at: f64| up_to.partition_point(|share| *share <= at) as u32;
        (0..count).map(|_| place(self.share())).collect()
    }
}

/// The sum to its last digit as `np.sum` has it, which adds in halves and eight at a time. A shape's
/// area can come to a whole number of samples, and one sample more draws all of them anew.
pub(crate) fn sum_as_numpy(values: &[f64]) -> f64 {
    let count = values.len();
    if count < 8 {
        return values.iter().sum();
    }
    if count > 128 {
        let half = count / 2;
        let (first, second) = values.split_at(half - half % 8);
        return sum_as_numpy(first) + sum_as_numpy(second);
    }
    let (eights, rest) = values.as_chunks::<8>();
    let mut sums = eights[0];
    for eight in &eights[1..] {
        for (sum, value) in sums.iter_mut().zip(eight) {
            *sum += value;
        }
    }
    let [a, b, c, d, e, f, g, h] = sums;
    let whole = ((a + b) + (c + d)) + ((e + f) + (g + h));
    rest.iter().fold(whole, |sum, value| sum + value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_numbers_are_numpys() {
        // one generator through all of it, as printed by numpy 2.5.4
        let mut chance = Chance::new();
        let shares: Vec<f64> = (0..4).map(|_| chance.share()).collect();
        assert_eq!(
            shares,
            [
                0.5118216247002567,
                0.9504636963259353,
                0.14415961271963373,
                0.9486494471372439
            ]
        );
        let some = chance.at_most((0..20000).collect(), 1000);
        assert_eq!(some.len(), 1000);
        assert_eq!(some[..6], [14240, 5697, 3192, 1872, 19809, 17055]);
        assert_eq!(chance.share(), 0.08400476777677468);
        let some = chance.at_most((0..12000).collect(), 11999);
        assert_eq!(some[..5], [6575, 5345, 11871, 2561, 4042]);
        assert_eq!(chance.share(), 0.9169811408885525);
        let places = chance.weighted(&[0.1, 0.0, 0.4, 0.2, 0.3], 8);
        assert_eq!(places, [4, 4, 3, 2, 3, 3, 2, 2]);
    }

    #[test]
    fn a_sum_is_numpys_to_the_last_digit() {
        // np.sum(1 / np.arange(1, n + 1)); added one by one, the last ends in 41
        let of = |count: u32| {
            let parts: Vec<f64> = (1..=count).map(|k| 1.0 / f64::from(k)).collect();
            sum_as_numpy(&parts)
        };
        assert_eq!(
            [7, 100, 1003].map(of),
            [2.5928571428571425, 5.187377517639621, 7.4884648745144435]
        );
    }

    #[test]
    fn no_more_than_the_most_are_all_kept_and_nothing_is_drawn() {
        let mut chance = Chance::new();
        assert_eq!(chance.at_most(vec![3, 1, 2], 3), [3, 1, 2]);
        assert_eq!(chance.share(), 0.5118216247002567);
    }
}
