//! The pictures: slices, sides, the roof and the building from around, each panel drawn into a cell
//! of the picture.

use std::cell::OnceCell;
use std::collections::BTreeMap;

use super::camera::{Camera, MISSED_M, Stands};
use super::canvas::{Canvas, Colour, LETTER, Rect, between, wide};
use super::plan::{
    BOUNDARY_DASHES, Bounds, FOOTPRINT_DASHES, NEIGHBOUR_DASHES, Plan, STEPS, TITLE, north,
    panel_size, scale_in, size,
};
use super::{
    BOUNDARY_COLOUR, FAR_POINTS, FOOTPRINT, INK, MODEL_COLOUR, MODEL_TINT, MOST_PIXELS, NEIGHBOUR,
    NEIGHBOURS_POINTS, NOBODYS_POINTS, NOT_LOOKED_AT, POINTS, Picture, Scene, WHITE,
};
use crate::cloud::median;
use crate::mesh::shadow;
use crate::report::in_thousands;
use crate::triangles::{length, normal};
use crate::{Grid, Ground, Mask, Patch, Triangle, height_map, section, section_mask};

/// The mesh's edges are drawn where its surface turns by more.
const SHARP_DEG: f64 = 12.0;
/// The most points a side or a solid is drawn from.
const MOST_DOTS: usize = 400_000;
/// Metres drawn past the building's reach and its shapes, and the most a shape is followed out.
const MARGIN_M: f64 = 3.0;
const MOST_PAST_M: f64 = 40.0;
/// The two maps' colours end at this many metres apart.
const MOST_APART_M: f64 = 6.0;
/// A model this far over the survey is striped, too.
const STRIPED_M: f64 = 1.0;
/// A cut's line is thin where no point is this many cells from it, a metre, and is asked in pieces
/// this long.
const NEAR_CELLS: usize = 4;
const PIECE_M: f64 = 0.5;
/// How much of the model's edges in a side covers the dots under them.
const EDGES_STRONG: f64 = 0.45;
/// Pixels beside a map for its colours and their numbers.
pub(super) const BAR: i64 = 6 * LETTER;
/// Pixels from one line of the foot to the next.
const LINE: i64 = LETTER + 7;
const SAMPLE: i64 = 40;

/// Where the building is looked at from: bearing and height, in degrees, and the title of the points
/// seen from there.
const VIEWS: [(f64, f64, &str); 3] = [
    (30.0, 45.0, "points, high"),
    (210.0, 45.0, "points, behind"),
    (-35.0, 14.0, "points, low"),
];

/// Of a neighbour's shape in full light, and how much of it is over what stands behind it.
const NEIGHBOURS_SURFACE: [f64; 3] = [214.0, 150.0, 236.0];
const NEIGHBOUR_OVER: f64 = 0.45;

type Place = [f64; 3];
/// A piece of a model's cut, on the ground.
type Cut = [[f64; 2]; 2];

/// A scene and what every picture of it needs.
pub(super) struct Ready<'a> {
    pub scene: &'a Scene<'a>,
    pub model: Option<&'a [Triangle]>,
    boundary: Ground,
    /// Of the plans, metres past the building and its shapes.
    pub plan: Bounds,
    /// The lowest and highest that the sides show.
    pub rise: [f64; 2],
    /// The model's edges.
    edges: Vec<[Place; 2]>,
    /// Over all of the plans, which the cloud's grid may not reach to the ends of.
    wide: Grid,
    /// Whether the model stands past the cloud's grid somewhere.
    is_past_grid: bool,
    /// Where the model ends, when it goes on past the plans or the sides.
    past_picture: Option<[f64; 6]>,
    /// The cells of `wide` on a neighbour's ground, once they are asked for.
    neighbours: OnceCell<Mask>,
}

/// What the maps show of each cell of the cloud's grid.
pub(super) struct Relief {
    survey: Vec<Top>,
    /// The model's tops, 0 where it has none.
    model: Option<Vec<f64>>,
    /// Those on `Ready::wide`, of a model that stands past the cloud's grid.
    past: Option<Vec<f64>>,
    /// The share of the building's cells with no point.
    pub empty: f64,
}

#[derive(Clone, Copy)]
enum Top {
    Height(f64),
    /// On the building's ground, and no point of the survey within a cell of it.
    NoPoints,
    /// Off the building's ground.
    Elsewhere,
}

/// The two sides: which axis runs across, which away from the eye, and the camera's bearing.
#[derive(Clone, Copy)]
pub(super) struct Side {
    across: usize,
    away: usize,
    bearing: f64,
    pub title: &'static str,
}

pub(super) const SIDES: [Side; 2] = [
    Side {
        across: 0,
        away: 1,
        bearing: 0.0,
        title: "side from -y",
    },
    Side {
        across: 1,
        away: 0,
        bearing: 90.0,
        title: "side from +x",
    },
];

/// What a view from around has in it.
#[derive(Clone, Copy)]
pub(super) enum Shown<'a> {
    Points,
    Shape(&'a [Triangle]),
    Both(&'a [Triangle]),
}

impl<'a> Ready<'a> {
    pub fn new(scene: &'a Scene<'a>) -> Ready<'a> {
        let cloud = scene.cloud;
        let own = cloud.reach.bounds().unwrap_or([0.0; 4]);
        let corners = || scene.shapes.iter().flat_map(|(_, shape)| *shape).flatten();
        let mut plan = own;
        for corner in corners() {
            for k in 0..2 {
                plan[k] = plan[k].min(corner[k].max(own[k] - MOST_PAST_M));
                plan[k + 2] = plan[k + 2].max(corner[k].min(own[k + 2] + MOST_PAST_M));
            }
        }
        let [across, up] = size(plan);
        let margin = MARGIN_M.max(across.max(up) * 0.03);
        let plan = [
            plan[0] - margin,
            plan[1] - margin,
            plan[2] + margin,
            plan[3] + margin,
        ];

        let counted = (0..cloud.points.xyz.len()).filter(|i| cloud.counted(*i));
        let highest = counted.map(|i| cloud.points.xyz[i][2]).fold(0.0, f64::max);
        let mut rise = [0.0, highest.max(cloud.top)];
        let most = rise[1] + MOST_PAST_M;
        for corner in corners() {
            rise[0] = f64::min(rise[0], corner[2].max(-MOST_PAST_M));
            rise[1] = f64::max(rise[1], corner[2].min(most));
        }
        let rise = [rise[0] - 2.0, rise[1] + MARGIN_M.max(rise[1] * 0.04)];
        let model = scene.model();
        let extent = model.and_then(extent);
        let past_picture = extent.filter(|[x0, y0, z0, x1, y1, z1]| {
            *x0 < plan[0]
                || *y0 < plan[1]
                || *x1 > plan[2]
                || *y1 > plan[3]
                || *z0 < rise[0]
                || *z1 > rise[1]
        });
        let is_past_grid = extent.is_some_and(|[x0, y0, _, x1, y1, _]| {
            !cloud.grid.holds([x0, y0]) || !cloud.grid.holds([x1, y1])
        });
        Ready {
            scene,
            model,
            boundary: scene.site.boundary(),
            plan,
            rise,
            edges: model.map(sharp_edges).unwrap_or_default(),
            wide: Grid::over(plan),
            is_past_grid,
            past_picture,
            neighbours: OnceCell::new(),
        }
    }

    pub fn relief(&self) -> Relief {
        let cloud = self.scene.cloud;
        let seen = Mask {
            cells: cloud
                .seen_tops()
                .iter()
                .map(|top| top.is_finite())
                .collect(),
            ..cloud.mask
        };
        let seen = seen.grown(1);
        let survey: Vec<Top> = (0..cloud.heights.len())
            .map(|cell| match (cloud.mask.cells[cell], seen.cells[cell]) {
                (false, _) => Top::Elsewhere,
                (true, false) => Top::NoPoints,
                (true, true) => Top::Height(cloud.heights[cell].max(0.0)),
            })
            .collect();
        let empty = survey.iter().filter(|top| matches!(top, Top::NoPoints));
        let empty = empty.count() as f64 / cloud.mask.count().max(1) as f64;
        Relief {
            survey,
            model: self.model.map(|model| height_map(&cloud.grid, model)),
            past: self
                .model
                .filter(|_| self.is_past_grid)
                .map(|model| height_map(&self.wide, model)),
            empty,
        }
    }

    /// The cell of the cloud's grid at a place, if there is one.
    fn cell(&self, at: [f64; 2]) -> Option<usize> {
        let grid = &self.scene.cloud.grid;
        grid.holds(at).then(|| grid.index(at))
    }

    /// The points near a height, the outlines on the ground and the model's cut.
    pub fn slice(&self, canvas: &mut Canvas, cell: Rect, scale: f64, z: f64, half: f64) {
        let Scene { cloud, site, .. } = self.scene;
        let plan = Plan::new(cell, scale, self.plan);
        let cut = self
            .model
            .map(|model| section(model, z))
            .unwrap_or_default();
        canvas.within(plan.area, |canvas| {
            if let Some(model) = self.model {
                let grid = if self.is_past_grid {
                    &self.wide
                } else {
                    &cloud.grid
                };
                let inside = section_mask(grid, model, z);
                plan.cells(canvas, |at, _| {
                    let is_in = grid.holds(at) && inside.cells[grid.index(at)];
                    is_in.then_some(MODEL_TINT)
                });
            }
            plan.rule(canvas);
            let large = if scale >= 6.0 { 3 } else { 2 };
            let about = (0..cloud.points.xyz.len())
                .filter(|i| (cloud.points.xyz[*i][2] - z).abs() < half)
                .map(|i| (i, [cloud.points.xyz[i][0], cloud.points.xyz[i][1]]));
            for (i, at) in about.clone().filter(|(i, _)| !cloud.inside[*i]) {
                let colour = if self.is_on_neighbours(i) {
                    NEIGHBOURS_POINTS
                } else {
                    NOBODYS_POINTS
                };
                canvas.dot(plan.spot(at), large - 1, colour);
            }
            for (_, at) in about.filter(|(i, _)| cloud.inside[*i]) {
                canvas.dot(plan.spot(at), large, POINTS);
            }
            for neighbour in &site.neighbours {
                plan.neighbour(canvas, &neighbour.ground);
            }
            plan.footprint(canvas, &site.footprint);
            plan.boundary(canvas, &self.boundary);
            let (sure, unsure) = self.shared(&cut, z, half);
            plan.model(canvas, &sure, 3.0);
            for [a, b] in &unsure {
                canvas.thin_line(plan.spot(*a), plan.spot(*b), MODEL_COLOUR);
            }
        });
        let title = title_of_slice(z, self.model.is_some() && cut.is_empty());
        plan.frame(canvas, &title, "x", "y");
    }

    /// Whether a point is over a neighbour's ground; the cloud tells it on its own grid alone.
    fn is_on_neighbours(&self, i: usize) -> bool {
        let Scene { cloud, site, .. } = self.scene;
        let [x, y, _] = cloud.points.xyz[i];
        if cloud.grid.holds([x, y]) {
            return cloud.on_neighbours[i];
        }
        let cells = self.neighbours.get_or_init(|| {
            let grounds = site.neighbours.iter().map(|neighbour| &neighbour.ground);
            let all = grounds.fold(Ground::from_rings(&[]), |all, ground| all.union(ground));
            self.wide.inside(&all)
        });
        self.wide.holds([x, y]) && cells.cells[self.wide.index([x, y])]
    }

    /// A cut in short pieces: those with one of the building's points of its height within `NEAR_CELLS`, and the rest.
    fn shared(&self, cut: &[Cut], z: f64, half: f64) -> (Vec<Cut>, Vec<Cut>) {
        let cloud = self.scene.cloud;
        let mut near = Mask {
            cells: vec![false; cloud.mask.cells.len()],
            ..cloud.mask
        };
        for (i, at) in cloud.points.xyz.iter().enumerate() {
            if cloud.counted(i) && (at[2] - z).abs() < half {
                near.cells[cloud.grid.index([at[0], at[1]])] = true;
            }
        }
        let near = near.grown(NEAR_CELLS);
        let pieces = cut.iter().flat_map(|[a, b]| {
            let long = (b[0] - a[0]).hypot(b[1] - a[1]);
            // a cut a kilometre long is no building's
            let count = (long / PIECE_M).ceil().clamp(1.0, 2000.0);
            let at =
                move |k: usize| [0, 1].map(|axis| a[axis] + k as f64 / count * (b[axis] - a[axis]));
            (0..count as usize).map(move |k| [at(k), at(k + 1)])
        });
        pieces.partition(|[a, b]| {
            let middle = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
            self.cell(middle).is_some_and(|cell| near.cells[cell])
        })
    }

    pub fn side_bounds(&self, side: Side) -> Bounds {
        let across = side.across;
        [
            self.plan[across],
            self.rise[0],
            self.plan[across + 2],
            self.rise[1],
        ]
    }

    /// The building from one side: its points, the nearer half over the far half, and the model's
    /// outline and edges.
    pub fn side(&self, canvas: &mut Canvas, cell: Rect, scale: f64, side: Side) {
        let bounds = self.side_bounds(side);
        let plan = Plan::new(cell, scale, bounds);
        let every = self.every();
        let points: Vec<Place> = self.own_points(-1.0).step_by(every).collect();
        let middle = median(points.iter().map(|at| at[side.away]).collect()).unwrap_or(0.0);
        let mut eye = [0.0, 0.0, (bounds[1] + bounds[3]) / 2.0];
        eye[side.across] = (bounds[0] + bounds[2]) / 2.0;
        let area = [plan.area.width() as usize, plan.area.height() as usize];
        let camera = Camera::new(side.bearing, 0.0, plan.scale, area, eye);
        let surface = self.model.map(|model| camera.surface(model));
        let corner = [plan.area.x0, plan.area.y0];
        let within = |[x, y]: [i64; 2]| [(x - corner[0]) as usize, (y - corner[1]) as usize];

        canvas.within(plan.area, |canvas| {
            if let Some(surface) = &surface {
                plan.cells(canvas, |_, at| {
                    surface.is_at(within(at)).then_some(MODEL_TINT)
                });
            }
            plan.rule(canvas);
            let size = if scale >= 8.0 { 2 } else { 1 };
            // from -y the lower y is nearer, from +x the higher x
            let is_near = |at: &Place| (at[side.away] < middle) == (side.away == 1);
            for (near, colour) in [(false, FAR_POINTS), (true, POINTS)] {
                for at in points.iter().filter(|at| is_near(at) == near) {
                    canvas.dot(plan.spot([at[side.across], at[2]]), size, colour);
                }
            }
            if let (Some(model), Some(surface)) = (self.model, &surface) {
                let level = |at: Place| [at[side.across], at[2]];
                for ends in &self.edges {
                    let [a, b] = ends.map(|at| plan.spot(level(at)));
                    canvas.faint_line(a, b, 1.0, MODEL_COLOUR, EDGES_STRONG);
                }
                let shape: Vec<_> = model.iter().map(|corners| corners.map(level)).collect();
                for ring in shadow(&shape).rings() {
                    let round: Vec<_> = ring.array_windows::<2>().copied().collect();
                    plan.model(canvas, &round, 2.5);
                }
                for at in points.iter().filter(|at| at[2] >= MISSED_M) {
                    let seen = camera.see(*at);
                    let [x, y] = seen.at;
                    let is_in = x >= 0.0 && y >= 0.0 && x < area[0] as f64 && y < area[1] as f64;
                    let at = [x as usize, y as usize];
                    if is_in && surface.stands(at, seen.depth) == Stands::Outside {
                        let spot = [x + corner[0] as f64, y + corner[1] as f64];
                        canvas.dot(spot, size + 1, INK);
                    }
                }
            }
            if let Some(ends) = self.boundary.bounds() {
                for along in [ends[side.across], ends[side.across + 2]] {
                    let line = [[along, bounds[3]], [along, bounds[1]]];
                    canvas.dashed(&plan.ring(&line), BOUNDARY_DASHES, 2.0, BOUNDARY_COLOUR);
                }
            }
        });
        let across = ["x", "y"][side.across];
        plan.frame(canvas, side.title, across, "z");
    }

    /// The building's points over a height.
    pub fn own_points(&self, over: f64) -> impl Iterator<Item = Place> {
        let cloud = self.scene.cloud;
        let own = cloud.points.xyz.iter().zip(&cloud.inside);
        own.filter(move |(at, inside)| **inside && at[2] > over)
            .map(|(at, _)| *at)
    }

    /// Of so many points one is drawn.
    pub fn every(&self) -> usize {
        (self.own_points(-1.0).count() / MOST_DOTS).max(1)
    }

    /// The plan of a map in a cell, with room for its colour bar.
    pub fn map_in(&self, cell: Rect, scale: f64) -> Plan {
        let mut plan = Plan::new(without_bar(cell), scale, self.plan);
        plan.cell = cell;
        plan
    }

    /// The survey's heights from above.
    pub fn heights(
        &self,
        canvas: &mut Canvas,
        cell: Rect,
        scale: f64,
        relief: &Relief,
        above: Option<f64>,
    ) -> Plan {
        let low = above.unwrap_or(0.0);
        let high = (self.scene.cloud.top + 0.5).max(low + 1.0);
        let plan = self.map_in(cell, scale);
        self.map(canvas, &plan, |place, at| {
            match relief.survey[self.cell(place)?] {
                Top::Height(z) if z >= low => Some(height_colour((z - low) / (high - low))),
                Top::Height(_) => Some(WHITE),
                Top::NoPoints => Some(no_points(at)),
                Top::Elsewhere => None,
            }
        });
        let title = match above {
            Some(low) => format!("survey's tops over {low:.0} m"),
            None => "survey: tops, m".to_owned(),
        };
        plan.frame(canvas, &title, "x", "y");
        bar(canvas, &plan, [low, high], false, height_colour);
        plan
    }

    /// The survey's tops less the model's from above.
    pub fn apart(
        &self,
        canvas: &mut Canvas,
        cell: Rect,
        scale: f64,
        relief: &Relief,
    ) -> Option<Plan> {
        let model = relief.model.as_ref()?;
        let plan = self.map_in(cell, scale);
        self.map(canvas, &plan, |place, at| {
            let Some(cell) = self.cell(place) else {
                let is_model = relief.past.as_ref()?[self.wide.index(place)] > 0.0;
                return is_model.then(|| off_ground(at));
            };
            match relief.survey[cell] {
                Top::Height(z) => Some(apart_colour(z - model[cell], at)),
                Top::NoPoints => Some(no_points(at)),
                Top::Elsewhere => (model[cell] > 0.0).then(|| off_ground(at)),
            }
        });
        plan.frame(canvas, APART, "x", "y");
        let ends = [-MOST_APART_M, MOST_APART_M];
        bar(canvas, &plan, ends, true, |share| {
            let metres = ends[0] + share * (ends[1] - ends[0]);
            apart_colour(metres, [0, (metres * 20.0) as i64])
        });
        Some(plan)
    }

    /// Cells in their colours, and the lines a map has over them.
    fn map(
        &self,
        canvas: &mut Canvas,
        plan: &Plan,
        colour: impl Fn([f64; 2], [i64; 2]) -> Option<Colour>,
    ) {
        canvas.within(plan.area, |canvas| {
            canvas.fill(plan.area, NOT_LOOKED_AT);
            plan.rule(canvas);
            plan.cells(canvas, colour);
            for ends in &self.edges {
                let [a, b] = ends.map(|at| plan.spot([at[0], at[1]]));
                if (a[0] - b[0]).hypot(a[1] - b[1]) > 0.05 * plan.scale {
                    canvas.thin_line(a, b, INK);
                }
            }
            plan.boundary(canvas, &self.boundary);
        });
    }

    /// The plan that the views from around are of, without the plans' margin.
    fn across(&self) -> f64 {
        let [x, y] = size(self.plan);
        x.hypot(y)
    }

    /// Metres up a view's picture.
    fn needed(&self, tilt: f64) -> f64 {
        let (sin, cos) = tilt.to_radians().sin_cos();
        (self.rise[1] - self.rise[0]) * cos + self.across() * sin
    }

    /// The most pixels a metre at which a view has room.
    fn scale_from(&self, width: i64, height: i64, tilt: f64) -> f64 {
        let across = width as f64 / self.across();
        across.min(height as f64 / self.needed(tilt)).max(1e-3)
    }

    /// The pixels a metre of the first view from around in a cell of this size.
    pub fn scale_of_solid(&self, width: i64, height: i64) -> f64 {
        self.scale_from(width, height - TITLE, VIEWS[0].1)
    }

    /// Where a view from around is drawn in its cell, and the eye.
    fn camera(&self, cell: Rect, view: usize, scale: Option<f64>) -> (Rect, Camera) {
        let (bearing, tilt, _) = VIEWS[view];
        let area = Rect {
            y0: cell.y0 + TITLE,
            ..cell
        };
        let size = [area.width().max(1), area.height().max(1)];
        let scale = scale.unwrap_or_else(|| self.scale_from(size[0], size[1], tilt));
        let middle = [
            (self.plan[0] + self.plan[2]) / 2.0,
            (self.plan[1] + self.plan[3]) / 2.0,
            (self.rise[0] + self.rise[1]) / 2.0,
        ];
        let size = size.map(|side| side as usize);
        (area, Camera::new(bearing, tilt, scale, size, middle))
    }

    /// A neighbour's shape over a view that has `shape` in it: what of the shape is behind it shows
    /// through.
    fn beside(
        &self,
        canvas: &mut Canvas,
        cell: Rect,
        view: usize,
        (shape, neighbour): (&[Triangle], &[Triangle]),
        scale: f64,
    ) {
        let (area, camera) = self.camera(cell, view, Some(scale));
        let (own, theirs) = (camera.surface(shape), camera.surface(neighbour));
        let colours = camera.shaded_in(NEIGHBOURS_SURFACE, neighbour, &theirs);
        let width = area.width().max(1) as usize;
        for (k, colour) in colours.into_iter().enumerate() {
            let Some(colour) = colour.filter(|_| theirs.is_before(&own, k)) else {
                continue;
            };
            let at = [k % width, k / width];
            let share = if own.is_at(at) { NEIGHBOUR_OVER } else { 1.0 };
            let [x, y] = at.map(|along| along as i64);
            canvas.blend(area.x0 + x, area.y0 + y, colour, share);
        }
    }

    /// The building from around, by the view's number.
    pub fn solid(
        &self,
        canvas: &mut Canvas,
        cell: Rect,
        view: usize,
        shown: Shown,
        title: &str,
        scale: Option<f64>,
    ) {
        canvas.text(cell.x0 + 8, cell.y0 + TITLE - LETTER - 6, INK, title);
        let (area, camera) = self.camera(cell, view, scale);
        let size = [area.width().max(1) as usize, area.height().max(1) as usize];
        let mut surface = None;
        if let Shown::Shape(shape) | Shown::Both(shape) = shown {
            let found = camera.surface(shape);
            let colours = camera.shaded(shape, &found);
            for (at, colour) in Rect::sized(0, 0, size[0] as i64, size[1] as i64)
                .pixels()
                .zip(colours)
            {
                if let Some(colour) = colour {
                    canvas.put(area.x0 + at[0], area.y0 + at[1], colour);
                }
            }
            surface = Some(found);
        }
        if let Shown::Shape(_) = shown {
            return;
        }
        let dots = camera.nearest(self.own_points(0.0).step_by(self.every()), 0.0);
        let top = self.scene.cloud.top.max(1.0);
        canvas.within(area, |canvas| {
            for dot in dots {
                let [x, y] = dot.at.map(|along| along as i64);
                let spot = [(area.x0 + x) as f64 + 0.5, (area.y0 + y) as f64 + 0.5];
                match &surface {
                    None => canvas.dot(spot, 2, height_colour(dot.z / top)),
                    Some(surface) => match surface.stands(dot.at, dot.depth) {
                        Stands::Outside if dot.z >= MISSED_M => canvas.dot(spot, 2, INK),
                        Stands::Behind => {}
                        _ => canvas.blend(area.x0 + x, area.y0 + y, POINTS, 0.75),
                    },
                }
            }
        });
    }

    /// The first lines under a picture: what it is of and what it rests on.
    pub fn told(&self) -> Vec<String> {
        let points = in_thousands(self.scene.cloud.scored());
        let mut told = vec![format!(
            "{}  evidence: lidar, {points} points",
            self.scene.bid
        )];
        if let Some((name, model)) = self.scene.shapes.last() {
            told.push(format!("{name}: {} triangles", in_thousands(model.len())));
        }
        if let Some([x0, y0, z0, x1, y1, z1]) = self.past_picture {
            told.push(format!(
                "MODEL GOES ON PAST THE PICTURE: \
                 x {x0:.0} to {x1:.0}, y {y0:.0} to {y1:.0}, z {z0:.0} to {z1:.0}"
            ));
        }
        told
    }

    pub fn boundary_told(&self, plan: Bounds) -> String {
        let past = self.boundary.bounds().is_some_and(|[x0, y0, x1, y1]| {
            x0 < plan[0] || y0 < plan[1] || x1 > plan[2] || y1 > plan[3]
        });
        let past = if past {
            ", goes on past the picture"
        } else {
            ""
        };
        format!("lots and footprint + 2 m{past}")
    }
}

/// A slice's title, short enough for the narrowest cell of a sheet.
pub(super) fn title_of_slice(z: f64, is_without_model: bool) -> String {
    if is_without_model && z >= 99.95 {
        format!("z {z:.0} NO MODEL")
    } else if is_without_model {
        format!("z {z:.1} NO MODEL")
    } else {
        format!("z {z:.1} m")
    }
}

/// The title of the map of the differences.
pub(super) const APART: &str = "survey less model, m";

fn without_bar(cell: Rect) -> Rect {
    Rect {
        x1: cell.x1 - BAR,
        ..cell
    }
}

/// A map's colours from low to high beside it, with their metres.
fn bar(
    canvas: &mut Canvas,
    plan: &Plan,
    [low, high]: [f64; 2],
    signed: bool,
    colour: impl Fn(f64) -> Colour,
) {
    let area = Rect::sized(plan.area.x1 + 10, plan.area.y0, 16, plan.area.height());
    for y in 0..area.height() {
        let share = 1.0 - (y as f64 + 0.5) / area.height() as f64;
        canvas.fill(Rect::sized(area.x0, area.y0 + y, 16, 1), colour(share));
    }
    // whole metres, each number at its own height
    let scale = area.height() as f64 / (high - low);
    let fits = |step: &&f64| **step * scale >= 2.0 * LETTER as f64;
    let step = STEPS.iter().find(fits).copied().unwrap_or(high - low);
    let first = (low / step).ceil() as i64;
    let last = (high / step).floor() as i64;
    for k in first..=last {
        let metres = k as f64 * step;
        let number = if signed && k != 0 {
            format!("{metres:+.0}")
        } else {
            format!("{metres:.0}")
        };
        let y = area.y1 - ((metres - low) * scale) as i64;
        canvas.fill(Rect::sized(area.x1, y.min(area.y1 - 1), 4, 1), INK);
        let text = (y - LETTER / 2).clamp(area.y0 - 2, area.y1 - LETTER + 2);
        canvas.text(area.x1 + 6, text, INK, &number);
    }
}

/// A colour between a list's, its first at 0 and its last at 1.
fn along(colours: &[Colour], share: f64) -> Colour {
    let at = share.clamp(0.0, 1.0) * (colours.len() - 1) as f64;
    let first = (at as usize).min(colours.len() - 2);
    between(colours[first], colours[first + 1], at - first as f64)
}

/// Dark to light and never back, so that the higher is the lighter without its colour too: matplotlib's
/// viridis, which is in the public domain (CC0).
pub(super) fn height_colour(share: f64) -> Colour {
    const COLOURS: [Colour; 10] = [
        [68, 1, 84],
        [72, 40, 120],
        [62, 74, 137],
        [49, 104, 142],
        [38, 130, 142],
        [31, 158, 137],
        [53, 183, 121],
        [109, 205, 89],
        [180, 222, 44],
        [253, 231, 37],
    ];
    along(&COLOURS, share)
}

/// Red where the survey is the higher, blue and striped where the model is.
fn apart_colour(metres: f64, [x, y]: [i64; 2]) -> Colour {
    const RED: [Colour; 4] = [
        [255, 255, 255],
        [246, 170, 145],
        [222, 85, 65],
        [140, 0, 25],
    ];
    const BLUE: [Colour; 4] = [
        [255, 255, 255],
        [165, 200, 235],
        [75, 135, 205],
        [15, 50, 120],
    ];
    if metres >= 0.0 {
        return along(&RED, metres / MOST_APART_M);
    }
    if metres < -STRIPED_M && (x + y).rem_euclid(9) < 2 {
        return WHITE;
    }
    along(&BLUE, -metres / MOST_APART_M)
}

/// The hatch of ground with no point.
fn no_points([x, y]: [i64; 2]) -> Colour {
    if (x + y).rem_euclid(8) < 2 || (x - y).rem_euclid(8) < 2 {
        [120, 120, 120]
    } else {
        [225, 225, 225]
    }
}

/// The stripes of a model off the building's ground.
fn off_ground([x, y]: [i64; 2]) -> Colour {
    if (x - y).rem_euclid(9) < 4 {
        [90, 40, 120]
    } else {
        [225, 205, 235]
    }
}

/// The least and the most of the triangles' corners: x0, y0, z0, x1, y1, z1.
fn extent(triangles: &[Triangle]) -> Option<[f64; 6]> {
    triangles.iter().flatten().fold(None, |ends, corner| {
        let ends: [f64; 6] = ends.unwrap_or([
            corner[0], corner[1], corner[2], corner[0], corner[1], corner[2],
        ]);
        Some([0, 1, 2, 3, 4, 5].map(|k| {
            if k < 3 {
                ends[k].min(corner[k])
            } else {
                ends[k].max(corner[k - 3])
            }
        }))
    })
}

/// The mesh's edges where its surface turns by more than `SHARP_DEG`, and those of one triangle
/// alone. Corners at the same millimetre are one.
fn sharp_edges(triangles: &[Triangle]) -> Vec<[Place; 2]> {
    type Corner = [i64; 3];
    let mut beside: BTreeMap<[Corner; 2], Vec<usize>> = BTreeMap::new();
    for (k, corners) in triangles.iter().enumerate() {
        let corners = corners.map(|at| at.map(|along| (along * 1000.0).round() as i64));
        for i in 0..3 {
            let mut ends = [corners[i], corners[(i + 1) % 3]];
            ends.sort_unstable();
            beside.entry(ends).or_default().push(k);
        }
    }
    let least = SHARP_DEG.to_radians().cos();
    let turns = |pair: &[usize]| {
        let [a, b] = [pair[0], pair[1]].map(|k| normal(&triangles[k]));
        let same = (0..3).map(|k| a[k] * b[k]).sum::<f64>().abs();
        same < least * length(a).max(1e-12) * length(b).max(1e-12)
    };
    let is_sharp = |of: &[usize]| of.len() == 1 || of.windows(2).any(turns);
    beside
        .iter()
        .filter(|([a, b], of)| a != b && is_sharp(of))
        .map(|(ends, _)| ends.map(|at| at.map(|along| along as f64 / 1000.0)))
        .collect()
}

/// What stands before a line of the legend.
pub(super) enum Mark {
    Dots(Colour),
    Line(f64, Colour),
    Thin(Colour),
    Dashes(&'static [f64], f64, Colour),
    Cells(fn([i64; 2]) -> Colour),
}

pub(super) type Legend = Vec<(Mark, String)>;

pub(super) fn legend_of_points(half: Option<f64>) -> Legend {
    let within = half.map_or(String::new(), |half| format!(" within {half} m of z"));
    vec![(
        Mark::Dots(POINTS),
        format!("blue dots: lidar points{within}"),
    )]
}

pub(super) fn legend_of_ground(ready: &Ready) -> Legend {
    let line =
        |dashes, width, colour, text: &str| (Mark::Dashes(dashes, width, colour), text.to_owned());
    vec![
        line(FOOTPRINT_DASHES, 2.0, FOOTPRINT, "green: footprint"),
        line(NEIGHBOUR_DASHES, 3.0, NEIGHBOUR, "purple: neighbours"),
        legend_of_boundary(ready, "boundary"),
    ]
}

pub(super) fn legend_of_others() -> Legend {
    vec![
        (
            Mark::Dots(NEIGHBOURS_POINTS),
            "light grey dots: a neighbour's".to_owned(),
        ),
        (
            Mark::Dots(NOBODYS_POINTS),
            "dark grey dots: on nobody's ground".to_owned(),
        ),
    ]
}

/// `name` says what of the boundary is drawn.
fn legend_of_boundary(ready: &Ready, name: &str) -> (Mark, String) {
    (
        Mark::Dashes(BOUNDARY_DASHES, 2.0, BOUNDARY_COLOUR),
        format!("{name}: {}", ready.boundary_told(ready.plan)),
    )
}

pub(super) fn legend_of_maps(ready: &Ready, relief: &Relief) -> Legend {
    let mut legend: Legend = vec![(
        Mark::Cells(no_points),
        format!(
            "hatched: no lidar point ({:.0}% of its ground)",
            100.0 * relief.empty
        ),
    )];
    legend.push((
        Mark::Cells(|_| NOT_LOOKED_AT),
        "beige: not the building's ground".to_owned(),
    ));
    if ready.model.is_some() {
        let cells = |colour, text: &str| (Mark::Cells(colour), text.to_owned());
        legend.extend([
            cells(
                |at| apart_colour(3.0, at),
                "red: model too low or missing; white: they agree",
            ),
            cells(
                |at| apart_colour(-3.0, at),
                "blue, striped: model too high or extra",
            ),
            cells(
                off_ground,
                "purple stripes: model off the building's ground",
            ),
            (
                Mark::Thin(INK),
                "thin black: the model's edges from above".to_owned(),
            ),
        ]);
    }
    legend
}

pub(super) fn legend_of_model() -> (Mark, String) {
    (Mark::Line(2.5, MODEL_COLOUR), "dark red: model".to_owned())
}

pub(super) fn legend_of_unsure() -> (Mark, String) {
    (
        Mark::Thin(MODEL_COLOUR),
        "thin dark red, in a slice: none of its points within 1 m".to_owned(),
    )
}

pub(super) fn legend_of_missed() -> (Mark, String) {
    (
        Mark::Dots(INK),
        format!("black dots: points over {MISSED_M} m outside the model"),
    )
}

/// The lines under a picture: some of text, and the legend.
pub(super) struct Foot {
    pub lines: Vec<String>,
    pub legend: Legend,
    /// How far +x is anticlockwise from east, for the arrow to the north; none under a picture
    /// without plans.
    pub north: Option<f64>,
}

/// Pixels at the right of the foot's first lines for the arrow to the north.
pub(super) const NORTH_WIDE: i64 = 72;
const NORTH_LINES: i64 = 3;

impl Foot {
    /// Each entry's start and its line, in a picture so wide, and how many lines there are.
    fn places(&self, width: i64) -> (Vec<[i64; 2]>, i64) {
        let (mut x, mut line) = (0, 0);
        let mut places = Vec::new();
        for (_, text) in &self.legend {
            let long = SAMPLE + 8 + wide(text);
            let is_by_north = self.north.is_some() && self.lines.len() as i64 + line < NORTH_LINES;
            let room = if is_by_north { NORTH_WIDE } else { 16 };
            if x > 0 && x + long > width - room {
                (x, line) = (0, line + 1);
            }
            places.push([x, line]);
            x += long + 28;
        }
        (places, line + i64::from(!self.legend.is_empty()))
    }

    pub fn height(&self, width: i64) -> i64 {
        let lines = self.lines.len() as i64 + self.places(width).1;
        let least = if self.north.is_some() { NORTH_LINES } else { 0 };
        lines.max(least) * LINE + 16
    }

    /// Draws it at the picture's lower edge, from `y` down.
    pub fn draw(&self, canvas: &mut Canvas, width: i64, y: i64) {
        for (k, line) in self.lines.iter().enumerate() {
            canvas.text(8, y + k as i64 * LINE, INK, line);
        }
        if let Some(angle_deg) = self.north {
            north(canvas, [(width - 34) as f64, (y + 28) as f64], angle_deg);
        }
        let y = y + self.lines.len() as i64 * LINE;
        for ((mark, text), [x, line]) in self.legend.iter().zip(self.places(width).0) {
            let sample = Rect::sized(x + 8, y + line * LINE, SAMPLE, LETTER);
            let level = (sample.y0 + LETTER / 2) as f64;
            let ends = [[sample.x0 as f64, level], [(sample.x1 - 4) as f64, level]];
            canvas.within(sample, |canvas| match mark {
                Mark::Dots(colour) => {
                    for (k, up) in [3.0, -4.0, 0.0, 5.0, -2.0, 3.0].iter().enumerate() {
                        let x = sample.x0 as f64 + 3.0 + 6.0 * k as f64;
                        canvas.dot([x, level + up], 3, *colour);
                    }
                }
                Mark::Line(width, colour) => canvas.line(ends[0], ends[1], *width, *colour),
                Mark::Thin(colour) => canvas.thin_line(ends[0], ends[1], *colour),
                Mark::Dashes(dashes, width, colour) => {
                    canvas.dashed(&ends, dashes, *width, *colour);
                }
                Mark::Cells(colour) => {
                    for at in Rect::sized(sample.x0, sample.y0, SAMPLE - 6, LETTER).pixels() {
                        canvas.put(at[0], at[1], colour(at));
                    }
                }
            });
            canvas.text(sample.x1 + 4, sample.y0, INK, text);
        }
    }
}

/// The least a picture is wide: its foot has long lines.
pub(super) const LEAST_WIDE: i64 = 1400;
const MOST: i64 = MOST_PIXELS as i64;

/// Panels of the same scale in rows, as large as a picture has room for, and the foot under them.
pub(super) fn tiled(
    panels: &[Bounds],
    beside: i64,
    foot: &Foot,
    draw: impl Fn(&mut Canvas, usize, Rect, f64),
) -> Picture {
    let count = panels.len().max(1) as i64;
    let rows = |columns: i64| (count + columns - 1) / columns;
    let foot_height = foot.height(MOST).max(foot.height(LEAST_WIDE));
    let room = MOST - foot_height;
    let scale_of = |columns: i64| {
        let scales = panels
            .iter()
            .map(|bounds| scale_in(MOST / columns - beside, room / rows(columns), *bounds));
        scales.fold(f64::INFINITY, f64::min)
    };
    let columns = 1..=count.min(4);
    let most = columns.clone().map(scale_of).fold(0.0, f64::max);
    // beside each other unless one below the other is truly larger
    let columns = columns
        .rev()
        .find(|columns| scale_of(*columns) >= most * 0.85);
    let columns = columns.unwrap_or(1);
    let scale = scale_of(columns);
    let sizes = panels.iter().map(|bounds| panel_size(scale, *bounds));
    let [mut across, mut up] = [1, 1];
    for [width, height] in sizes {
        across = across.max(width + beside);
        up = up.max(height + 4);
    }
    let width = (across * columns).clamp(LEAST_WIDE, MOST);
    let (across, up) = (width / columns, up.min(room / rows(columns)));
    let below = up * rows(columns);
    let mut canvas = Canvas::new(width, below + foot.height(width));
    for k in 0..panels.len() {
        let (row, column) = (k as i64 / columns, k as i64 % columns);
        let cell = Rect::sized(column * across, row * up, across, up);
        draw(&mut canvas, k, cell, scale);
    }
    foot.draw(&mut canvas, width, below + 10);
    canvas.picture()
}

/// The points within `half` of each height, the outlines on the ground and the model's cut.
pub fn slices(scene: &Scene, heights: &[f64], half: f64) -> Picture {
    let ready = Ready::new(scene);
    let mut legend = legend_of_points(Some(half));
    legend.extend(legend_of_others());
    if ready.model.is_some() {
        let (mark, text) = legend_of_model();
        legend.push((mark, format!("{text} cut at z, pink inside it")));
        legend.push(legend_of_unsure());
    }
    legend.extend(legend_of_ground(&ready));
    let foot = Foot {
        lines: ready.told(),
        legend,
        north: Some(scene.angle_deg),
    };
    let panels = vec![ready.plan; heights.len()];
    tiled(&panels, 0, &foot, |canvas, k, cell, scale| {
        ready.slice(canvas, cell, scale, heights[k], half);
    })
}

/// The building from -y and from +x, its points and the model's outline and edges.
pub fn sides(scene: &Scene) -> Picture {
    let ready = Ready::new(scene);
    let foot = Foot {
        lines: ready.told(),
        legend: legend_of_sides(&ready),
        north: None,
    };
    let panels = SIDES.map(|side| ready.side_bounds(side));
    tiled(&panels, 0, &foot, |canvas, k, cell, scale| {
        ready.side(canvas, cell, scale, SIDES[k]);
    })
}

/// A side has the boundary's ends alone, and a model over it in the plan can lie between them.
const SIDES_BOUNDARY: &str = "boundary, its outermost";

pub(super) fn legend_of_sides(ready: &Ready) -> Legend {
    let mut legend: Legend = vec![
        (
            Mark::Dots(POINTS),
            "blue dots: lidar points, nearer half".to_owned(),
        ),
        (Mark::Dots(FAR_POINTS), "orange dots: far half".to_owned()),
    ];
    if ready.model.is_some() {
        let (mark, text) = legend_of_model();
        legend.push((mark, format!("{text}, pink inside it")));
        legend.push(legend_of_missed());
    }
    legend.push(legend_of_boundary(ready, SIDES_BOUNDARY));
    legend
}

/// The survey's tops from above, only those over `above` when it is given, and those less the model's.
pub fn roof(scene: &Scene, above: Option<f64>) -> Picture {
    let ready = Ready::new(scene);
    let relief = ready.relief();
    let mut legend = legend_of_maps(&ready, &relief);
    legend.push(legend_of_boundary(&ready, "boundary"));
    let foot = Foot {
        lines: ready.told(),
        legend,
        north: Some(scene.angle_deg),
    };
    let panels = vec![ready.plan; if ready.model.is_some() { 2 } else { 1 }];
    tiled(&panels, BAR, &foot, |canvas, k, cell, scale| {
        if k == 0 {
            ready.heights(canvas, cell, scale, &relief, above);
        } else {
            ready.apart(canvas, cell, scale, &relief);
        }
    })
}

/// The points, each shape and the points on the model, from three sides.
pub fn round_the_building(scene: &Scene) -> Picture {
    round_beside(scene, &[])
}

/// The same with the shapes of neighbours beside the model, in a colour of their own.
pub fn round_beside(scene: &Scene, beside: &[&[Triangle]]) -> Picture {
    let ready = Ready::new(scene);
    let mut columns = vec![(Shown::Points, String::new())];
    for (name, shape) in &scene.shapes {
        columns.push((Shown::Shape(shape), (*name).to_owned()));
    }
    let mut legend: Legend = vec![];
    if let Some((name, shape)) = scene.shapes.last() {
        columns.push((Shown::Both(shape), format!("points on {name}")));
        legend = legend_of_solid();
    }
    legend.push(legend_of_heights());
    if !beside.is_empty() {
        legend.push((
            Mark::Cells(|_| NEIGHBOURS_SURFACE.map(|part| part as u8)),
            "purple: a neighbour's shape on the same ground, seen through before the model"
                .to_owned(),
        ));
    }
    let foot = Foot {
        lines: ready.told(),
        legend,
        north: None,
    };
    let width = MOST / (columns.len() as i64).max(3);
    let foot_height = foot.height(LEAST_WIDE);
    let needed: f64 = VIEWS.iter().map(|(_, tilt, _)| ready.needed(*tilt)).sum();
    let room = MOST - foot_height - VIEWS.len() as i64 * (TITLE + 1);
    let scale = (width as f64 / ready.across()).min(room as f64 / needed);
    let rows = VIEWS.map(|(_, tilt, _)| (ready.needed(tilt) * scale) as i64 + TITLE);
    let whole = (width * columns.len() as i64).max(LEAST_WIDE);
    let below: i64 = rows.iter().sum();
    let mut canvas = Canvas::new(whole, below + foot.height(whole));
    let mut y = 0;
    for (view, height) in rows.iter().enumerate() {
        for (column, (shown, title)) in columns.iter().enumerate() {
            let title = if column == 0 { VIEWS[view].2 } else { title };
            let cell = Rect::sized(column as i64 * width, y, width - 4, *height);
            canvas.within(cell, |canvas| {
                ready.solid(canvas, cell, view, *shown, title, Some(scale));
                // the last two columns have the model
                if let Some((_, model)) = scene.shapes.last()
                    && column >= scene.shapes.len()
                {
                    for neighbour in beside {
                        ready.beside(canvas, cell, view, (model, neighbour), scale);
                    }
                }
            });
        }
        y += height;
    }
    foot.draw(&mut canvas, whole, below + 10);
    canvas.picture()
}

pub(super) fn legend_of_heights() -> (Mark, String) {
    (
        Mark::Cells(|[x, _]| height_colour((x % 34) as f64 / 33.0)),
        "lidar points alone: dark is low, light is high".to_owned(),
    )
}

pub(super) fn legend_of_solid() -> Legend {
    vec![
        (
            Mark::Cells(|_| [200, 196, 187]),
            "grey solid: model; bare, no point is at its surface".to_owned(),
        ),
        (
            Mark::Dots(POINTS),
            "blue on it: lidar points within 1 m of it".to_owned(),
        ),
        legend_of_missed(),
    ]
}

/// The patches' numbers, counted from 1, each in its own patch and none on another.
pub(super) fn number(canvas: &mut Canvas, plan: &Plan, ready: &Ready, patches: &[Patch]) {
    const HALF: f64 = 14.0;
    let grid = &ready.scene.cloud.grid;
    let mut taken: Vec<[f64; 2]> = Vec::new();
    for (k, patch) in patches.iter().enumerate() {
        let [x0, y0, x1, y1] = patch.bounds;
        let middle = plan.spot([(x0 + x1) / 2.0, (y0 + y1) / 2.0]);
        let mut spots: Vec<[f64; 2]> = patch
            .cells
            .iter()
            .map(|(row, column)| {
                let along = |start: f64, cell: usize| start + (cell as f64 + 0.5) * crate::CELL_M;
                plan.spot([along(grid.x0, *column), along(grid.y0, *row)])
            })
            .collect();
        let from = |spot: &[f64; 2]| (spot[0] - middle[0]).hypot(spot[1] - middle[1]);
        spots.sort_by(|a, b| from(a).total_cmp(&from(b)));
        let Some(first) = spots.first().copied() else {
            continue;
        };
        // out in rings when the patch has no room
        spots.extend((1..12).flat_map(|ring| {
            (0..12).map(move |turn| {
                let (sin, cos) = (f64::from(turn) * std::f64::consts::PI / 6.0).sin_cos();
                let away = f64::from(ring) * HALF;
                [first[0] + away * cos, first[1] + away * sin]
            })
        }));
        let text = (k + 1).to_string();
        let half = HALF.max(wide(&text) as f64 / 2.0 + 4.0);
        let area = plan.area;
        let is_free = |spot: &&[f64; 2]| {
            let apart = |other: &[f64; 2]| {
                (other[0] - spot[0]).abs() > 2.0 * half || (other[1] - spot[1]).abs() > 2.0 * HALF
            };
            spot[0] - half > area.x0 as f64
                && spot[0] + half < area.x1 as f64
                && spot[1] - HALF > area.y0 as f64
                && spot[1] + HALF < area.y1 as f64
                && taken.iter().all(apart)
        };
        let spot = spots.iter().find(is_free).copied().unwrap_or(first);
        taken.push(spot);
        if spot != first {
            canvas.line(first, spot, 1.5, INK);
        }
        canvas.disc(spot, half + 1.5, INK);
        canvas.disc(spot, half - 0.5, WHITE);
        let [x, y] = spot.map(|along| along.round() as i64);
        canvas.text(x - wide(&text) / 2 + 1, y - LETTER / 2 + 1, INK, &text);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::{Cloud, Points, Site};

    #[test]
    fn the_cut_passes_where_the_models_corners_are() {
        let ring = vec![[-10.0, -10.0], [10.0, -10.0], [10.0, 10.0], [-10.0, 10.0]];
        let site = Site {
            bid: "made".to_owned(),
            footprint: Ground::from_rings(std::slice::from_ref(&ring)),
            neighbours: vec![],
            lots: Ground::from_rings(&[]),
        };
        let at = |k: usize, z: f64| [ring[k % 4][0], ring[k % 4][1], z];
        let walls: Vec<Triangle> = (0..4)
            .flat_map(|k| {
                let [a, b, c, d] = [at(k, 0.0), at(k + 1, 0.0), at(k + 1, 50.0), at(k, 50.0)];
                [[a, b, c], [a, c, d]]
            })
            .collect();
        // with points on the corners' edges the line is thick, with none thin
        for zs in [0..0, 0..100] {
            let xyz: Vec<_> = zs
                .flat_map(|z| (0..4).map(move |k| (k, z)))
                .map(|(k, z)| at(k, f64::from(z) / 2.0))
                .collect();
            let noise = vec![false; xyz.len()];
            let cloud = Cloud::of(Arc::new(Points { xyz, noise }), &site, &[]);
            let scene = Scene {
                bid: "made",
                angle_deg: 0.0,
                site: &site,
                cloud: &cloud,
                shapes: vec![("model", &walls)],
            };
            let ready = Ready::new(&scene);
            let cell = Rect::sized(0, 0, 600, 600);
            let scale = scale_in(600, 600, ready.plan);
            let mut canvas = Canvas::new(600, 600);
            ready.slice(&mut canvas, cell, scale, 20.0, 1.0);
            let picture = canvas.picture();
            let plan = Plan::new(cell, scale, ready.plan);
            for corner in &ring {
                let [x, y] = plan.spot(*corner).map(|along| along as i64);
                let is_model = |[dx, dy]: [i64; 2]| {
                    let start = (3 * ((y + dy) * 600 + x + dx)) as usize;
                    picture.rgb[start..start + 3] == MODEL_COLOUR
                };
                assert!(
                    Rect::sized(-1, -1, 3, 3).pixels().any(is_model),
                    "{corner:?}"
                );
            }
        }
    }

    #[test]
    fn a_boxs_edges_are_its_twelve_and_no_diagonal() {
        let at = |x: f64, y: f64, z: f64| [x, y, z];
        let faces = [
            [
                at(0., 0., 0.),
                at(0., 1., 0.),
                at(1., 1., 0.),
                at(1., 0., 0.),
            ],
            [
                at(0., 0., 1.),
                at(1., 0., 1.),
                at(1., 1., 1.),
                at(0., 1., 1.),
            ],
            [
                at(0., 0., 0.),
                at(1., 0., 0.),
                at(1., 0., 1.),
                at(0., 0., 1.),
            ],
            [
                at(1., 0., 0.),
                at(1., 1., 0.),
                at(1., 1., 1.),
                at(1., 0., 1.),
            ],
            [
                at(1., 1., 0.),
                at(0., 1., 0.),
                at(0., 1., 1.),
                at(1., 1., 1.),
            ],
            [
                at(0., 1., 0.),
                at(0., 0., 0.),
                at(0., 0., 1.),
                at(0., 1., 1.),
            ],
        ];
        let halves: Vec<Triangle> = faces
            .iter()
            .flat_map(|[a, b, c, d]| [[*a, *b, *c], [*a, *c, *d]])
            .collect();
        assert_eq!(sharp_edges(&halves).len(), 12);
        // without its lid the lid's edges are open ones, and stay
        assert_eq!(sharp_edges(&halves[..2]).len(), 4);
        // a triangle with two corners at one place has no edge there
        assert_eq!(
            sharp_edges(&[[at(0., 0., 0.), at(0., 0., 0.), at(1., 0., 0.)]]).len(),
            1
        );
    }

    #[test]
    fn what_the_survey_shows_and_does_not_look_unlike() {
        let grey = |[r, g, b]: Colour| {
            0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b)
        };
        // the model's lines and the points, without their colours
        assert!((grey(POINTS) - grey(MODEL_COLOUR)).abs() > 60.0);
        assert!((grey(FAR_POINTS) - grey(MODEL_COLOUR)).abs() > 60.0);
        assert!((grey(FAR_POINTS) - grey(POINTS)).abs() > 50.0);
        let heights: Vec<f64> = (0..=20)
            .map(|k| grey(height_colour(f64::from(k) / 20.0)))
            .collect();
        assert!(heights.is_sorted());
        // the hatch has two shades at any place
        let hatch: Vec<Colour> = (0..8).map(|x| no_points([x, 0])).collect();
        assert!(hatch.iter().any(|colour| colour != &hatch[0]));
    }
}
