//! Which points are the building's, and a model's plan, sections and tops: the Python tools' tests,
//! by their names and with their numbers.

mod scenes;

use std::sync::Arc;

use scenes::{BOX, grown, points_on, site, surveyed, triangles, with_strays};
use sfh_measure::{
    CELL_M, Cloud, Grid, Ground, MESH_REACH_M, Mask, MeshFault, Points, Triangle, height_map,
    not_stray, plan_outline, read_mesh, section, section_mask,
};

const CELL_AREA: f64 = CELL_M * CELL_M;

fn area(mask: &Mask) -> f64 {
    mask.count() as f64 * CELL_AREA
}

fn close(a: f64, b: f64, within: f64) -> bool {
    (a - b).abs() <= within
}

/// The box's points, and a wall 15 m from the middle, 5 m past the footprint.
fn points() -> (Vec<[f64; 3]>, usize) {
    let mut points = points_on(BOX);
    let far_wall = points_on(grown(BOX, 5.0))
        .into_iter()
        .filter(|at| at[0] == 15.0);
    let before = points.len();
    points.extend(far_wall);
    let count = points.len() - before;
    (points, count)
}

fn outline_of(by: f64) -> Ground {
    plan_outline(&triangles(grown(BOX, by)))
}

/// How many of the points scored are on the far wall.
fn far_points(outlines: &[Ground]) -> usize {
    let cloud = Cloud::of(surveyed(points().0), &site(&[]), outlines);
    let far = |i: &usize| cloud.counted(*i) && cloud.points.xyz[*i][0] == 15.0;
    (0..cloud.points.xyz.len()).filter(far).count()
}

#[test]
fn stray_points_are_dropped() {
    let points = points_on(BOX);
    let kept = not_stray(&with_strays(&points, 20));
    assert!(kept[..points.len()].iter().all(|kept| *kept));
    assert!(kept[points.len()..].iter().all(|kept| !kept));
    assert!(not_stray(&[]).is_empty());
}

#[test]
fn points_outside_the_reach_do_not_count() {
    let on_box = points_on(BOX);
    let shed = points_on([14.0, -10.0, 0.0, 18.0, 10.0, 8.0]);
    let all = [on_box.clone(), shed].concat();
    let cloud = Cloud::of(surveyed(all), &site(&[]), &[]);
    assert_eq!(cloud.scored(), on_box.len());
    assert!((0..on_box.len()).all(|i| cloud.counted(i)));
}

#[test]
fn a_model_past_the_footprint_brings_its_ground_into_the_reach() {
    let points = surveyed(points_on(grown(BOX, 4.0)));
    let at_wall = |cloud: &Cloud| -> Vec<bool> {
        let pairs = cloud.points.xyz.iter().zip(&cloud.inside);
        pairs
            .filter(|(at, _)| at[0] == 14.0)
            .map(|(_, inside)| *inside)
            .collect()
    };
    let without = at_wall(&Cloud::of(points.clone(), &site(&[]), &[]));
    assert!(!without.is_empty() && without.iter().all(|inside| !inside));
    let with = at_wall(&Cloud::of(points, &site(&[]), &[outline_of(4.0)]));
    assert!(with.iter().all(|inside| *inside));
}

#[test]
fn the_plan_of_triangles_that_break_an_exact_union() {
    // 105 triangles of 0261010A in plan, turned: GEOS stops at them with 'Ring edge missing'
    let corners: Vec<[[f64; 2]; 3]> =
        serde_json::from_str(include_str!("scenes/broken-union.json")).unwrap();
    assert_eq!(corners.len(), 105);
    let flat: Vec<Triangle> = corners
        .iter()
        .map(|corners| corners.map(|[x, y]| [x, y, 0.0]))
        .collect();
    let outline = plan_outline(&flat);
    assert!(close(outline.area(), 590.247, 0.01)); // the Python's
    // no ring of it crosses itself or another: read even-odd, they are the same ground
    let again = Ground::from_rings(&outline.rings());
    assert!(close(again.area(), outline.area(), 1e-4));
    let reach = outline.buffer(0.01);
    for [a, b, c] in corners {
        let middle = [0, 1].map(|k| (a[k] + b[k] + c[k]) / 3.0);
        assert!(reach.contains(middle), "{middle:?}");
    }
}

#[test]
fn a_neighbours_ground_is_not_in_the_reach() {
    let site = site(&[[10.0, -20.0, 20.0, 20.0]]);
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site, &[]);
    let bounds = cloud.reach.bounds().unwrap();
    for (found, side) in bounds.iter().zip([-11.0, -11.0, 10.0, 11.0]) {
        assert!(close(*found, side, 0.1), "{bounds:?}");
    }
}

#[test]
fn no_hair_of_ground_is_left_between_two_neighbours() {
    // side by side past the box's right wall, of one line between them
    for k in 1..20 {
        let line = f64::from(k) / 3.0;
        let site = site(&[[10.0, -31.7, 20.0, line], [10.0, line, 57.3, 90.1]]);
        let cloud = Cloud::of(surveyed(vec![]), &site, &[]);
        let bounds = cloud.reach.bounds().unwrap();
        assert!(close(bounds[2], 10.0, 0.01), "{line}: {bounds:?}");
    }
}

#[test]
fn sections_and_heights_of_a_box() {
    let grid = Grid::over([-12.0, -12.0, 12.0, 12.0]);
    let model = triangles(BOX);
    assert!(close(area(&section_mask(&grid, &model, 25.0)), 400.0, 1e-6));
    assert_eq!(section_mask(&grid, &model, 51.0).count(), 0);
    let top = height_map(&grid, &model);
    let highest = top.iter().copied().fold(0.0, f64::max);
    assert!(close(highest, 50.0, 1e-6));
    let covered = top.iter().filter(|z| **z > 0.0).count();
    assert!(close(covered as f64 * CELL_AREA, 400.0, 1e-6));
}

#[test]
fn the_top_of_a_sloped_triangle_is_its_height_over_each_cell() {
    let grid = Grid::over([0.0, 0.0, 8.0, 8.0]);
    // z = 10 + x + 3 y: each corner has a height of its own
    let height = |x: f64, y: f64| 10.0 + x + 3.0 * y;
    let corners = [[0.0, 0.0], [8.0, 0.0], [0.0, 8.0]];
    let slope: Triangle = corners.map(|[x, y]| [x, y, height(x, y)]);
    let top = height_map(&grid, &[slope]);
    for [x, y] in [
        [0.125, 0.125],
        [6.125, 0.625],
        [0.625, 6.125],
        [3.125, 2.375],
    ] {
        let found = top[grid.index([x, y])];
        assert!(close(found, height(x, y), 1e-9), "{found} at {x}, {y}");
    }
    assert_eq!(top[grid.index([7.125, 7.125])], 0.0);
}

#[test]
fn a_section_has_the_solid_on_its_left() {
    let cut = section(&triangles(BOX), 25.0);
    assert_eq!(cut.len(), 8);
    for [[x0, y0], [x1, y1]] in cut {
        // the middle of the box is at the origin
        assert!(x0 * y1 - x1 * y0 > 0.0);
    }
    assert!(section(&triangles(BOX), 51.0).is_empty());
}

#[test]
fn a_point_past_the_footprint_counts_when_a_model_reaches_it() {
    assert_eq!(far_points(&[]), 0);
    assert_eq!(far_points(&[outline_of(4.5)]), points().1);
}

#[test]
fn the_same_point_counts_when_only_the_other_model_reaches_it() {
    let (near, far) = (outline_of(0.0), outline_of(4.5));
    assert_eq!(far_points(&[far.clone(), near.clone()]), points().1);
    assert_eq!(far_points(&[near, far]), points().1);
}

#[test]
fn points_inside_a_neighbour_are_left_out_even_within_a_metre() {
    let site = site(&[[14.75, -20.0, 30.0, 20.0]]);
    let cloud = Cloud::of(surveyed(points().0), &site, &[outline_of(4.5)]);
    let on_box = points_on(BOX).len();
    assert_eq!(cloud.scored(), on_box);
    assert!((0..on_box).all(|i| cloud.counted(i)));
}

#[test]
fn stray_points_are_not_scored() {
    let on_box = points_on(BOX);
    let mut points = with_strays(&on_box, 5);
    for stray in &mut points[on_box.len()..] {
        // within the metre, and 5 m apart up the wall
        *stray = [9.5, 10.5, stray[2] + 60.0];
    }
    let cloud = Cloud::of(surveyed(points), &site(&[]), &[]);
    assert_eq!(cloud.scored(), on_box.len());
    assert!(cloud.inside[on_box.len()..].iter().all(|inside| *inside));
}

#[test]
fn a_cloud_holds_no_noise() {
    let mut xyz = points_on(BOX);
    let on_box = xyz.len();
    // enough together to be no strays, and over the roof
    xyz.extend(vec![[0.0, 0.0, 60.0]; 20]);
    let noise = (0..xyz.len()).map(|i| i >= on_box).collect();
    let cloud = Cloud::of(Arc::new(Points { xyz, noise }), &site(&[]), &[]);
    assert_eq!(cloud.points.xyz.len(), on_box);
    assert_eq!(cloud.scored(), on_box);
    assert_eq!(cloud.top, 50.0);
}

#[test]
fn the_plan_and_the_walls_of_a_box() {
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site(&[]), &[]);
    // to a metre past the walls, less the corners: the Python's 7,686 cells
    assert_eq!(cloud.plan(25.0).count(), 7686);
    assert_eq!(cloud.mask.count(), 7732);
    assert_eq!(cloud.plan(51.0).count(), 0);
    let mut walls = 0;
    for (at, on_wall) in cloud.points.xyz.iter().zip(&cloud.on_wall) {
        assert_eq!(*on_wall, at[2] < 49.0, "{at:?}");
        walls += usize::from(*on_wall);
    }
    assert!(walls > 0);
}

#[test]
fn a_building_with_no_ground_or_no_points_has_an_empty_cloud() {
    let nowhere = sfh_measure::Site {
        footprint: Ground::from_rings(&[]),
        ..site(&[])
    };
    let cloud = Cloud::of(surveyed(points_on(BOX)), &nowhere, &[]);
    assert_eq!((cloud.scored(), cloud.top), (0, 0.0));
    let cloud = Cloud::of(surveyed(vec![]), &site(&[]), &[]);
    assert_eq!(cloud.scored(), 0);
    assert_eq!(cloud.plan(5.0).count(), 0);
}

fn bytes_of(mesh: &[Triangle]) -> Vec<u8> {
    let numbers = mesh.iter().flatten().flatten();
    numbers.flat_map(|along| along.to_le_bytes()).collect()
}

#[test]
fn a_mesh_is_read_as_it_was_written() {
    let mesh = triangles(BOX);
    assert_eq!(read_mesh(&bytes_of(&mesh)), Ok(mesh.clone()));
    assert_eq!(read_mesh(&[]), Ok(vec![]));
    let cut = &bytes_of(&mesh)[1..];
    assert_eq!(read_mesh(cut), Err(MeshFault::Size(cut.len())));
}

#[test]
fn a_mesh_with_a_corner_that_is_nowhere_near_is_refused() {
    let with = |along: f64| {
        let mut mesh = triangles(BOX);
        mesh[3][1][2] = along;
        read_mesh(&bytes_of(&mesh))
    };
    assert!(with(MESH_REACH_M).is_ok() && with(-MESH_REACH_M).is_ok());
    for along in [f64::NAN, f64::INFINITY, -f64::INFINITY, 1e200, -1.001e6] {
        let fault = with(along).unwrap_err();
        assert!(matches!(fault, MeshFault::Corner { triangle: 3, .. }));
        let told = fault.to_string();
        assert!(told.starts_with("triangle 3 has a corner at"), "{told}");
        assert!(told.contains("over 1000 km off"), "{told}");
    }
}

/// A mask, and the rings the Python's `Grid.outline` gives of it on a grid that starts at 1/8.
#[derive(serde::Deserialize)]
struct Outlined {
    tolerance: f64,
    mask: Vec<String>,
    rings: Vec<Vec<[f64; 2]>>,
}

#[test]
fn an_outline_has_the_corners_the_python_leaves() {
    let all: Vec<Outlined> = serde_json::from_str(include_str!("scenes/outlines.json")).unwrap();
    for (k, case) in all.iter().enumerate() {
        let (rows, columns) = (case.mask.len(), case.mask[0].len());
        let grid = Grid {
            x0: 0.125,
            y0: 0.125,
            rows,
            columns,
        };
        let mask = Mask {
            rows,
            columns,
            cells: case.mask.concat().chars().map(|cell| cell == '#').collect(),
        };
        let ours = grid.outline(&mask, case.tolerance);
        assert_eq!(ours.rings(), case.rings, "mask {k}");
    }
}

#[test]
fn a_cloud_counts_the_points_it_shares_with_no_one() {
    let points = surveyed(points_on(BOX));
    let count = points.xyz.len();
    let shares = Cloud::of(points.clone(), &site(&[]), &[]);
    assert!(Arc::ptr_eq(&shares.points, &points));
    let cells = shares.grid.columns * shares.grid.rows;
    let least = 4 * count + 10 * cells;
    let taken = shares.bytes();
    assert!(
        (least..least + 10_000).contains(&taken),
        "{taken} of {least}"
    );
    // the noise is left out of a copy, which is the cloud's alone
    let mut with_noise = Points::clone(&points);
    with_noise.xyz.push([0.0, 0.0, 90.0]);
    with_noise.noise.push(true);
    let own = Cloud::of(Arc::new(with_noise), &site(&[]), &[]);
    assert_eq!(own.bytes(), taken + points.bytes());
}
