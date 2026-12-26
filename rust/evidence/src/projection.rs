//! Between EPSG:3857, which the survey is in, and EPSG:7131, the City's metres.

use std::f64::consts::{FRAC_PI_2, FRAC_PI_4};
use std::sync::LazyLock;

use proj4rs::Proj;
use proj4rs::transform::transform;

/// EPSG:3857's sphere, in metres.
const WEB_RADIUS_M: f64 = 6_378_137.0;

/// EPSG:7131. It has no datum shift from EPSG:3857, whose longitudes and latitudes are read as
/// being on its ellipsoid.
const CITY: &str = "+proj=etmerc +lat_0=37.75 +lon_0=-122.45 +k=1.000007 +x_0=48000 +y_0=24000 \
                    +ellps=GRS80 +units=m +no_defs";
const DEGREES: &str = "+proj=longlat +ellps=GRS80 +no_defs";

struct Projections {
    city: Proj,
    degrees: Proj,
}

static PROJECTIONS: LazyLock<Projections> = LazyLock::new(|| Projections {
    city: Proj::from_proj_string(CITY).expect("the City's projection is well formed"),
    degrees: Proj::from_proj_string(DEGREES).expect("longitude and latitude are well formed"),
});

/// Moves one place, in radians on the side of `degrees`; not a number where neither can hold it.
fn moved(from: &Proj, to: &Proj, x: f64, y: f64) -> [f64; 2] {
    let mut at = (x, y);
    match transform(from, to, &mut at) {
        Ok(()) => [at.0, at.1],
        Err(_) => [f64::NAN; 2],
    }
}

/// A place in EPSG:3857, in EPSG:7131.
pub fn to_7131(x: f64, y: f64) -> [f64; 2] {
    let longitude = x / WEB_RADIUS_M;
    let latitude = 2.0 * (y / WEB_RADIUS_M).exp().atan() - FRAC_PI_2;
    let p = &*PROJECTIONS;
    moved(&p.degrees, &p.city, longitude, latitude)
}

/// A place in EPSG:7131, in EPSG:3857.
pub fn from_7131(at: [f64; 2]) -> [f64; 2] {
    let p = &*PROJECTIONS;
    let [longitude, latitude] = moved(&p.city, &p.degrees, at[0], at[1]);
    [
        WEB_RADIUS_M * longitude,
        WEB_RADIUS_M * (FRAC_PI_4 + latitude / 2.0).tan().ln(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apart(a: [f64; 2], b: [f64; 2]) -> f64 {
        (a[0] - b[0]).hypot(a[1] - b[1])
    }

    // pyproj 3.8.0's numbers
    #[test]
    fn three_places_as_pyproj_has_them() {
        for (from, to) in [
            ([-13630000.0, 4540000.0], [48848.749647, 20712.575850]),
            ([-13620000.5, 4550000.25], [56760.020254, 28600.439034]),
            ([-13638000.0, 4545000.0], [42515.335311, 24656.815716]),
        ] {
            assert!(apart(to_7131(from[0], from[1]), to) < 1e-5);
            assert!(apart(from_7131(to), from) < 1e-4);
        }
    }
}
