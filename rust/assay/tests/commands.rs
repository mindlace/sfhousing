//! What each command of a modeling agent prints, writes and draws. The worker is the fake one, and
//! the survey a made one: all the points of the box that rust/golden/ept-box has every fiftieth of.

mod common;
#[path = "../../measure/tests/scenes/mod.rs"]
mod scenes;

use std::fs;
use std::io::{BufRead, BufReader, Cursor, Read, Write};
use std::net::TcpListener;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::sync::mpsc::{Receiver, channel};
use std::thread;

use assay::Reply;
use common::server::{Place, Server, fetching, last, next, waiting};
use common::{Gate, lines, wait_until};
use las::{Builder, Point, Transform, Vector, Writer};
use scenes::{BOX, points_on};
use serde_json::{Value, json};
use sfh_evidence::from_7131;
use sfh_measure::{Frame, Picture};

const NAME: &str = "L1_made";
const FILE: &str = "tree/pipeline/towers/L1_made.json";
const WORK: &str = "tree/pipeline/.cache/towers/made";

fn golden() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../golden/ept-box")
}

/// What stands in the golden folder of the building: its frame, ground and shift.
fn request() -> &'static Value {
    static REQUEST: OnceLock<Value> = OnceLock::new();
    REQUEST.get_or_init(|| {
        let bytes = fs::read(golden().join("expected.json")).unwrap();
        let mut all: Value = serde_json::from_slice(&bytes).unwrap();
        all["request"].take()
    })
}

fn number(value: &Value) -> f64 {
    value.as_f64().unwrap()
}

/// The survey's one node: the box's points where the survey has them.
fn node() -> &'static [u8] {
    static NODE: OnceLock<Vec<u8>> = OnceLock::new();
    NODE.get_or_init(|| {
        let of = request();
        let frame = Frame {
            origin: [0, 1].map(|k| number(&of["frame"]["origin"][k])),
            angle_deg: number(&of["frame"]["angle"]),
        };
        let place = |[x, y, z]: [f64; 3]| {
            let [east, north] = frame.to_map([x, y]);
            let [dx, dy] = [0, 1].map(|k| number(&of["shift"][k]));
            let [x, y] = from_7131([east + dx, north + dy]);
            [x, y, z + number(&of["groundM"])]
        };
        let points: Vec<[f64; 3]> = points_on(BOX).into_iter().map(place).collect();
        let along = |k: usize| Transform {
            scale: 0.001,
            offset: points[0][k].floor(),
        };
        let mut header = Builder::from((1, 2));
        header.point_format.is_compressed = true;
        header.transforms = Vector {
            x: along(0),
            y: along(1),
            z: along(2),
        };
        let mut writer =
            Writer::new(Cursor::new(Vec::new()), header.into_header().unwrap()).unwrap();
        for [x, y, z] in points {
            let point = Point {
                x,
                y,
                z,
                ..Point::default()
            };
            writer.write_point(point).unwrap();
        }
        writer.close().unwrap();
        writer.into_inner().unwrap().into_inner()
    })
}

/// A place whose survey is there, and its server.
fn place() -> (Place, Server) {
    let place = Place::new(6);
    write_survey(&place);
    let server = place.server("a");
    (place, server)
}

fn write_survey(place: &Place) {
    for folder in ["h", "n"] {
        fs::create_dir_all(place.at("ept").join(folder)).unwrap();
    }
    for file in ["ept.json", "h/0-0-0-0.json"] {
        fs::copy(golden().join(file), place.at("ept").join(file)).unwrap();
    }
    fs::write(place.at("ept/n/0-0-0-0.laz"), node()).unwrap();
}

fn shape(boxes: &[[f64; 6]]) -> Value {
    json!({ "frame": request()["frame"], "boxes": boxes })
}

fn picture(path: &Path) -> Picture {
    let bytes = fs::read(path).unwrap_or_else(|why| panic!("{}: {why}", path.display()));
    let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
    let mut rgb = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut rgb).unwrap();
    Picture {
        width: info.width as usize,
        height: info.height as usize,
        rgb,
    }
}

/// The place of the first line that starts so.
fn line_of(text: &str, start: &str) -> usize {
    let found = text.lines().position(|line| line.starts_with(start));
    found.unwrap_or_else(|| panic!("no line starts with {start}:\n{text}"))
}

/// The points are what a large building takes its slots for, and the check reads none.
#[test]
fn a_large_building_has_one_slot_while_its_shape_is_checked() {
    let place = Place::new(6);
    write_survey(&place);
    // the node is as wide as the earth, and over 9 million of these lie about the building
    let many = json!({ "0-0-0-0": 6_000_000_000_000_000_000_u64 });
    fs::write(place.at("ept/h/0-0-0-0.json"), many.to_string()).unwrap();
    let servers = [place.server("a"), place.server("b")];
    let gate = Gate(place.at("gate"));
    let mut large = shape(&[BOX]);
    large["mark"] = json!(place.at("marks"));
    large["hold"] = json!(gate.0);
    place.write_shape(NAME, large);
    place.write_shape("short", json!({}));

    let mut large = servers[0].asked("try L1");
    wait_until(|| lines(&place.at("marks")).len() == 1);
    for server in &servers {
        assert_eq!(server.done("try short").0, 0);
    }
    let status = servers[0].status();
    assert!(status.contains("1 running  0 waiting"), "{status}");
    gate.open();
    let (code, out, err) = last(&mut large);
    assert_eq!((code, err.as_str()), (0, ""), "{out}");
    line_of(&out, "sheet");
}

/// Every wait is told at once at these servers.
#[test]
fn what_is_in_memory_is_answered_while_another_has_every_slot() {
    let place = Place::new(1);
    write_survey(&place);
    let server = place.server("a");
    let list = "height 0 0\nbox -9 -9 45 9 9 55";
    let questions = ["ask made height 0 0", "walls made 5 20", "profile made"];
    // in the frame of its first draft, then in its file's
    let of_draft = questions.map(|words| server.done(words));
    place.write_shape(NAME, shape(&[BOX]));
    let of_file = questions.map(|words| server.done(words));
    let of_list = server.done_with("ask made -", list);

    let gate = Gate(place.at("gate"));
    let marks = place.at("marks");
    place.write_shape("long", json!({ "mark": marks, "hold": gate.0 }));
    let mut long = server.asked("try long");
    wait_until(|| lines(&marks).len() == 1);
    let at_once = |client: &mut UnixStream| match next(client) {
        Reply::Done { code, out, err } => (code, out, err),
        other => panic!("{other:?}"),
    };
    let again = questions.map(|words| at_once(&mut server.asked(words)));
    assert_eq!(again, of_file);
    let mut client = server.asked_with(&place.at("tree"), "ask made -", Some(list));
    assert_eq!(at_once(&mut client), of_list);
    fs::remove_file(place.at(FILE)).unwrap();
    let again = questions.map(|words| at_once(&mut server.asked(words)));
    assert_eq!(again, of_draft);
    assert!(again.iter().all(|(code, ..)| *code == 0), "{again:?}");
    let status = server.status();
    assert!(status.contains("1 running  0 waiting"), "{status}");
    let room = "  0 answered from memory  0 waiting for a place there  ";
    assert!(status.contains(room), "{status}");

    // the same building in a frame that nobody has asked about: its points have to be read
    let mut turned = shape(&[BOX]);
    turned["frame"]["angle"] = json!(number(&turned["frame"]["angle"]) + 1.0);
    place.write_shape(NAME, turned);
    let mut unread = server.asked("ask made height 0 0");
    assert_eq!(waiting(&mut unread).0, 0);
    gate.open();
    assert_eq!(last(&mut long).0, 0);
    assert_eq!(last(&mut unread).0, 0);
}

#[test]
fn a_try_of_a_sound_box_tells_the_check_the_measures_and_the_sheet() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let (code, out, err) = server.done("try L1");
    assert_eq!((code, err.as_str()), (0, ""), "{out}");
    let checked = line_of(&out, "check: ok");
    let measured = line_of(&out, "wall 0.0");
    let drawn = line_of(&out, "sheet: ");
    assert!(checked < measured && measured < drawn, "{out}");
    assert_eq!(drawn + 1, out.lines().count(), "{out}");
    let sheet = place.at(WORK).join("sheet.png");
    assert!(
        out.ends_with(&format!("sheet: {}\n", sheet.display())),
        "{out}"
    );
    assert!(sheet.is_absolute());
    assert_eq!(picture(&sheet).width, 1560);
}

#[test]
fn a_try_tells_the_ground_that_another_file_stands_on_as_no_fault() {
    let (place, server) = place();
    let shared = |bid: &str, places: usize, heights: Value| {
        json!({
            "bid": bid, "name": format!("L2_{bid}.json"), "m2": 17.26, "widthM": 1.06,
            "places": places, "bounds": [9.0, -10.04, 10.0, 6.26], "heights": heights
        })
    };
    let mut with = shape(&[BOX]);
    with["shared"] = json!([
        shared("n1", 1, json!([0.0, 8.34])),
        shared("n2", 3, Value::Null),
        shared("n3", 1, json!([0.0, 8.0])),
        shared("n4", 1, json!([0.0, 8.0])),
        shared("n5", 1, json!([0.0, 8.0])),
    ]);
    with["unread"] = json!(["L3_half.json"]);
    place.write_shape(NAME, with);
    let (code, out, err) = server.done("try L1");
    assert_eq!((code, err.as_str()), (0, ""), "{out}");
    let first = line_of(&out, "SHARED GROUND ");
    let lines: Vec<&str> = out.lines().skip(first).take(7).collect();
    assert_eq!(
        lines[..2],
        [
            "SHARED GROUND 17.3 m2, 1.1 m wide on average, with n1 (L2_n1.json): x 9.0 to 10.0, \
             y -10.0 to 6.3; both stand there from z 0.0 to 8.3",
            "SHARED GROUND 17.3 m2, 1.1 m wide on average, with n2 (L2_n2.json): 3 places in x 9.0 \
             to 10.0, y -10.0 to 6.3; one stands over the other",
        ]
    );
    assert_eq!(
        lines[4],
        "1 more SHARED GROUND: scripts/assay try made --all names them"
    );
    assert!(lines[5].starts_with("  SHARED GROUND: no fault, a place to settle. "));
    assert!(lines[5].contains("say it in your report"), "{out}");
    assert_eq!(
        lines[6],
        "  not held to L3_half.json, a neighbour's, which cannot be read as it is now"
    );
    assert!(line_of(&out, "check: ok") < first && first < line_of(&out, "wall 0.0"));
    let (_, all, _) = server.done("try L1 --all");
    assert_eq!(all.matches("\nSHARED GROUND ").count(), 5, "{all}");
    assert!(!all.contains("more SHARED"), "{all}");

    place.write_shape(NAME, shape(&[BOX]));
    let (_, out, _) = server.done("try L1");
    assert!(
        !out.contains("SHARED") && !out.contains("not held"),
        "{out}"
    );
}

#[test]
fn the_sheet_draws_a_shape_over_two_lots_whole() {
    let (place, server) = place();
    let sheet = |shape: Value| {
        place.write_shape(NAME, shape);
        let (code, out, _) = server.done("try L1");
        assert_eq!(code, 0, "{out}");
        (picture(&place.at(WORK).join("sheet.png")), out)
    };
    let (whole, _) = sheet(shape(&[BOX]));
    // its pieces meet along x 0
    let halves = [
        [-10.0, -10.0, 0.0, 0.0, 10.0, 50.0],
        [0.0, -10.0, 0.0, 10.0, 10.0, 50.0],
    ];
    let mut parted = shape(&halves);
    parted["joined"] = json!([BOX]);
    let (drawn, out) = sheet(parted);
    line_of(&out, "wall 0.0");
    let apart = whole.rgb.iter().zip(&drawn.rgb).filter(|(a, b)| a != b);
    assert_eq!(apart.count(), 0);
}

#[test]
fn a_try_of_a_corner_outside_tells_the_fault_first_and_draws_the_points() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[[-10.0, -10.0, 0.0, 15.0, 10.0, 50.0]]));
    let (code, out, _) = server.done("try made");
    assert_eq!(code, 1, "{out}");
    let fault = line_of(&out, "  FAULT a box stands 5.00 m past");
    assert!(fault < line_of(&out, "  note"), "{out}");
    assert!(fault < line_of(&out, "check: 1 fault(s)"), "{out}");
    line_of(
        &out,
        "nothing is measured: a fault left no finished pieces, and the sheet shows the points alone",
    );
    line_of(
        &out,
        "to see the shape as the file has it: scripts/assay look made slices",
    );
    picture(&place.at(WORK).join("sheet.png"));
}

#[test]
fn a_file_cut_off_in_the_middle_is_a_fault_and_the_whole_one_is_not() {
    let (place, server) = place();
    let whole = shape(&[BOX]).to_string();
    fs::write(place.at(FILE), &whole[..whole.len() / 2]).unwrap();
    let (code, out, err) = server.done("try made");
    assert_eq!((code, err.as_str()), (1, ""), "{out}");
    assert_eq!(out.matches("FAULT").count(), 1, "{out}");
    assert!(out.contains("L1_made.json"), "{out}");
    fs::write(place.at(FILE), whole).unwrap();
    assert_eq!(server.done("try made").0, 0);
    // and one with a frame that breaks the form: no picture can be made of it
    let mut broken = shape(&[BOX]);
    broken["isBroken"] = json!(true);
    place.write_shape(NAME, broken);
    let (code, out, _) = server.done("try made");
    assert_eq!(code, 1, "{out}");
    line_of(&out, "nothing is measured: ");
    assert!(!out.contains("scripts/assay look"), "{out}");
}

#[test]
fn a_frame_far_from_the_building_is_said_and_the_server_goes_on() {
    let (place, server) = place();
    let mut far = shape(&[BOX]);
    far["frame"]["origin"][0] = json!(1e300);
    place.write_shape(NAME, far);
    let (code, out, _) = server.done("try made");
    assert_eq!(code, 1, "{out}");
    assert!(out.contains("the frame starts"), "{out}");
    assert!(
        out.contains("put its origin at the building's middle"),
        "{out}"
    );
    let (code, _, err) = server.done("look made slices");
    assert_eq!(code, 1, "{err}");
    assert!(err.contains("the frame starts"), "{err}");
    place.write_shape(NAME, shape(&[BOX]));
    assert_eq!(server.done("try made").0, 0);
}

#[test]
fn a_building_with_no_points_is_checked_all_the_same() {
    let (place, server) = place();
    for words in [
        "look bare 3d",
        "ask bare section 5",
        "profile bare",
        "score bare",
    ] {
        let (code, _, err) = server.done(words);
        assert_eq!(code, 2, "{words}: {err}");
        assert!(err.contains("no survey evidence (LiDAR)"), "{words}: {err}");
    }
    place.write_shape("L1_bare", shape(&[BOX]));
    let (code, out, _) = server.done("try bare");
    assert_eq!(code, 0, "{out}");
    line_of(&out, "check: ok");
    line_of(&out, "no survey evidence (LiDAR)");
    place.write_shape("L1_bare", shape(&[[-10.0, -10.0, 0.0, 15.0, 10.0, 50.0]]));
    let (code, out, _) = server.done("try bare");
    assert_eq!(code, 1, "{out}");
    line_of(&out, "no survey evidence (LiDAR)");
}

#[test]
fn a_survey_that_cannot_be_read_leaves_the_checks_answer() {
    let place = Place::new(2);
    let server = place.server("a");
    place.write_shape(NAME, shape(&[BOX]));
    let (code, out, err) = server.done("try made");
    assert_eq!(code, 2, "{out}{err}");
    line_of(&out, "check: ok");
    assert!(err.contains("ept.json: the server answered 404"), "{err}");
    // and it is read once it is there
    write_survey(&place);
    assert_eq!(server.done("try made").0, 0);
}

#[test]
fn eight_tries_at_once_in_one_folder_leave_a_whole_sheet() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let mut clients = [(); 8].map(|()| server.asked("try made --work out"));
    for client in &mut clients {
        let (code, out, err) = last(client);
        assert_eq!(code, 0, "{out}{err}");
    }
    picture(&place.at("tree/out/sheet.png"));
    assert_eq!(fs::read_dir(place.at("tree/out")).unwrap().count(), 1);
    // the site is kept
    let asks = lines(&place.at("asks"));
    let count = |kind: &str| asks.iter().filter(|ask| *ask == kind).count();
    assert_eq!((count("check"), count("site")), (8, 1));
}

#[test]
fn a_try_measures_the_file_as_it_is_now() {
    let (place, server) = place();
    let walls = [0.0, 1.0].map(|by| {
        place.write_shape(NAME, shape(&[[-10.0, -10.0, 0.0, 10.0 - by, 10.0, 50.0]]));
        let (_, out, _) = server.done("try made");
        out.lines()
            .nth(line_of(&out, "walls by side"))
            .unwrap()
            .to_owned()
    });
    assert!(
        walls[0].contains("+x +0.00") || walls[0].contains("+x -0.00"),
        "{walls:?}"
    );
    // the points stand outside by the metre
    assert!(walls[1].contains("+x +1.00"), "{walls:?}");
}

#[test]
fn two_worktrees_are_answered_by_one_server_each_from_its_own_file() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let other = place.at("other");
    fs::create_dir_all(other.join("pipeline/towers")).unwrap();
    let low = shape(&[[-10.0, -10.0, 0.0, 10.0, 10.0, 40.0]]).to_string();
    fs::write(other.join("pipeline/towers/L1_made.json"), low).unwrap();
    let mut clients = [&place.at("tree"), &other].map(|tree| server.asked_from(tree, "try made"));
    let [own, others] = clients.each_mut().map(|client| last(client).1);
    assert!(!own.contains("MISSING"), "{own}");
    assert!(others.contains("MISSING"), "{others}");
    for (tree, out) in [(place.at("tree"), own), (other, others)] {
        assert!(out.contains(&format!("sheet: {}", tree.display())), "{out}");
    }
}

#[test]
fn a_part_far_off_is_left_out_of_the_cloud_and_said() {
    let (place, server) = place();
    let mut far = shape(&[BOX, [900_000.0, 0.0, 0.0, 900_010.0, 10.0, 20.0]]);
    far["isDrawnAnyway"] = true.into();
    place.write_shape(NAME, far);
    let (code, out, _) = server.done("try made");
    assert_eq!(code, 1);
    assert!(
        out.contains("goes on to 900000 m past the footprint"),
        "{out}"
    );
    assert!(out.contains("over 30 m past it is left out"), "{out}");
    assert!(
        line_of(&out, "check: 1 fault(s)") < line_of(&out, "wall 0.0"),
        "{out}"
    );
    picture(&place.at(WORK).join("sheet.png"));
    // the file's own shape is drawn as well, without that part
    let (code, out, err) = server.done("look made slices --z 5");
    assert_eq!(code, 0, "{err}");
    assert!(out.contains("left out"), "{out}");
    // but it is given no score
    let (code, _, err) = server.done("score made");
    assert_eq!(code, 1);
    assert!(
        err.contains("L1_made.json") && err.contains("no score"),
        "{err}"
    );
}

#[test]
fn a_new_file_is_never_written_over_another_and_its_space_is_told() {
    let (place, server) = place();
    let (code, out, err) = server.done("new made");
    assert_eq!((code, err.as_str()), (0, ""), "{out}");
    let path = place.at(FILE);
    assert_eq!(out.lines().next(), Some(path.to_str().unwrap()));
    let space = out.lines().nth(1).unwrap();
    // the draft's angle is found to a fraction of a degree
    assert!(space.starts_with("space: x -12."), "{space}");
    assert!(
        space.ends_with(" (its lots and footprint plus 2 m)"),
        "{space}"
    );
    let sheet = place.at(WORK).join("sheet.png");
    assert_eq!(
        out.lines().last(),
        Some(format!("sheet: {}", sheet.display()).as_str())
    );
    picture(&sheet);
    let before = fs::read_to_string(&path).unwrap();
    let written: Value = serde_json::from_str(&before).unwrap();
    assert!(
        (number(&written["boxes"][0][5]) - 50.0).abs() < 0.2,
        "{written}"
    );
    let (code, _, err) = server.done("new made");
    assert_eq!((code, err), (2, format!("{} exists\n", path.display())));
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
    let (code, _, err) = server.done("new nowhere");
    assert_eq!((code, err.as_str()), (1, "nowhere stands on no lot\n"));
}

#[test]
fn a_score_is_written_and_a_dry_run_is_not() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let read = || fs::read_to_string(place.at(FILE)).unwrap();
    let before = read();
    let (code, out, err) = server.done("score made --dry-run");
    assert_eq!((code, err.as_str()), (0, ""), "{out}");
    line_of(&out, "Where the model differs from the points");
    assert!(
        out.lines().last().unwrap().contains("draws the model"),
        "{out}"
    );
    assert_eq!(read(), before);
    assert!(!out.contains("a LiDAR top of 0.0"), "{out}");
    // one line, as of several
    let (_, out, _) = server.done("score made --short");
    assert_eq!(out.lines().count(), 1, "{out}");
    let scores = serde_json::from_str::<Value>(&read()).unwrap()["comparison"].take();
    assert!(number(&scores["today"]["roofM"]) > 4.0, "{scores}");
    assert!(number(&scores["model"]["roofM"]) < 0.1, "{scores}");
    assert!(scores["trees"].is_null(), "{scores}");
}

#[test]
fn a_tree_of_the_review_is_left_out_and_one_that_is_not_there_is_an_error() {
    let (place, server) = place();
    // half of the box 10 m too low: the points over it stand for a tree
    let low = [0.0, -10.0, 0.0, 10.0, 10.0, 40.0];
    let mut text = shape(&[[-10.0, -10.0, 0.0, 0.0, 10.0, 50.0], low]);
    place.write_shape(NAME, text.clone());
    let read = || fs::read_to_string(place.at(FILE)).unwrap();
    let scored = || {
        let (code, out, err) = server.done("score made --short");
        assert_eq!((code, err.as_str()), (0, ""), "{out}");
        serde_json::from_str::<Value>(&read()).unwrap()["comparison"].take()
    };
    let all = scored();
    assert!(number(&all["model"]["roofM"]) > 1.0, "{all}");

    // a packet of the same shape tells the place
    let (_, out, _) = server.done("review made");
    let packet: Value = serde_json::from_str(&out).unwrap();
    let place_of = &packet["patches"][0];
    let tree = json!({
        "kind": place_of["kind"], "areaM2": place_of["area_m2"], "bounds": place_of["bounds"]
    });
    text["trees"] = json!([tree]);
    place.write_shape(NAME, text.clone());
    let without = scored();
    assert!(number(&without["model"]["roofM"]) < 0.3, "{without}");
    assert_eq!(without["trees"]["places"], 1);
    let left = number(&without["trees"]["points"]);
    assert!(
        left > 0.0 && number(&without["points"]) < number(&all["points"]),
        "{without}"
    );

    text["trees"][0]["bounds"][0] = json!(-123.45);
    place.write_shape(NAME, text);
    let before = read();
    let (code, out, err) = server.done("score made");
    assert_eq!((code, out.as_str()), (1, ""));
    assert!(err.contains("the points show no such place"), "{err}");
    assert_eq!(read(), before);
}

#[test]
fn a_file_that_changed_while_it_was_scored_is_left_alone() {
    let (place, server) = place();
    let gate = Gate(place.at("gate"));
    let marks = place.at("marks");
    let mut text = shape(&[BOX]);
    text["hold"] = gate.0.to_str().into();
    text["mark"] = marks.to_str().into();
    place.write_shape(NAME, text);
    let mut client = server.asked("score made");
    wait_until(|| lines(&marks).len() == 1);
    let edited = shape(&[[-10.0, -10.0, 0.0, 10.0, 10.0, 49.0]]).to_string();
    fs::write(place.at(FILE), &edited).unwrap();
    gate.open();
    let (code, _, err) = last(&mut client);
    assert_eq!(code, 1);
    assert!(err.contains("L1_made.json: changed while"), "{err}");
    assert_eq!(fs::read_to_string(place.at(FILE)).unwrap(), edited);
}

#[test]
fn a_folded_file_is_told_in_the_line_of_the_worker() {
    let (place, server) = place();
    let (code, _, err) = server.done("fold made");
    assert_eq!(code, 2);
    assert!(err.contains("made has no shape file"), "{err}");
    place.write_shape(NAME, shape(&[BOX]));
    let line = "L1_made.json: 1 solids, now 1 entries\n";
    assert_eq!(server.done("fold made"), (0, line.into(), String::new()));
    let written: Value =
        serde_json::from_str(&fs::read_to_string(place.at(FILE)).unwrap()).unwrap();
    assert_eq!(written["folded"], true);
    // it reads no point of the survey, and is refused as the worker says
    let (code, out, err) = server.done("fold made");
    assert_eq!((code, out.as_str()), (1, ""));
    assert!(err.contains("L1_made.json: is folded already"), "{err}");
    let asks = lines(&place.at("asks"));
    assert_eq!(asks, ["find", "find", "fold", "find", "fold"]);
}

#[test]
fn a_file_whose_scores_are_out_of_date_says_why_and_the_others_nothing() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let why = server.done("score made --why");
    assert_eq!(why, (0, "L1_made.json: not scored\n".into(), String::new()));
    assert_eq!(server.done("score made --short").0, 0);
    assert_eq!(
        server.done("score made --why"),
        (0, String::new(), String::new())
    );
    let (code, _, err) = server.done("score other --why");
    assert_eq!(code, 2);
    assert!(err.contains("other has no shape file"), "{err}");
}

#[test]
fn why_is_asked_once_for_many_files_or_for_all() {
    let (place, server) = place();
    for name in ["L1_a", "L1_b", "L1_c"] {
        place.write_shape(name, shape(&[BOX]));
    }
    let mut gone = shape(&[BOX]);
    gone["isGone"] = true.into();
    place.write_shape("L1_gone", gone);
    let told = "L1_gone.json: the data has no building of that id\n";
    let out = "L1_a.json: not scored\nL1_b.json: not scored\nL1_c.json: not scored\n";
    assert_eq!(
        server.done("score --why"),
        (1, out.to_owned(), told.to_owned())
    );
    assert_eq!(lines(&place.at("asks")), ["score-stale"]);

    // one that is not there leaves the others to be told
    let (code, out, err) = server.done("score a other c --why");
    assert_eq!(
        (code, out.as_str()),
        (1, "L1_a.json: not scored\nL1_c.json: not scored\n")
    );
    assert!(err.starts_with("other has no shape file"), "{err}");
    let asks = lines(&place.at("asks"));
    assert_eq!(asks[1..], ["find", "find", "find", "score-stale"]);
    // and none at all are not all
    let (code, out, _) = server.done("score other another --why");
    assert_eq!((code, out.as_str()), (1, ""));
}

/// All of the city's in one would pass what a worker may take.
#[test]
fn a_worker_is_asked_about_fifty_files_at_a_time() {
    let (place, server) = place();
    for n in 0..101 {
        place.write_shape(&format!("L1_b{n:03}"), shape(&[BOX]));
    }
    let (code, out, err) = server.done("score --why");
    assert_eq!((code, err.as_str()), (0, ""));
    let all: String = (0..101)
        .map(|n| format!("L1_b{n:03}.json: not scored\n"))
        .collect();
    assert_eq!(out, all);
    assert_eq!(lines(&place.at("asks")), ["score-stale"; 3]);
}

#[test]
fn a_batch_that_ends_its_worker_is_asked_again_in_halves() {
    let place = Place::new(6);
    write_survey(&place);
    let _server = place.server_for_client();
    for n in 0..101 {
        let mut file = shape(&[BOX]);
        if ![0, 7, 40, 100].contains(&n) {
            file["comparison"] = json!({ "points": 1 });
        }
        if n == 7 {
            file["exitAbove"] = 0.into();
        }
        if n == 40 {
            file["exitAbove"] = 9.into();
        }
        place.write_shape(&format!("L1_b{n:03}"), file);
    }
    let (code, out, err) = client(&place, "score --stale --dry-run", None, None);
    assert_eq!(code, 1);
    assert_eq!(err.lines().count(), 1, "{err}");
    assert!(
        err.starts_with("L1_b007.json: the worker ended during "),
        "{err}"
    );
    let old = ["b000", "b040", "b100"].map(|bid| format!("L1_{bid}.json: not scored\n"));
    assert!(
        out.starts_with(&format!("{}3 to score\nL1_b000.json: on ", old.concat())),
        "{out}"
    );
    assert_eq!(out.lines().count(), 7, "{out}");
}

#[test]
fn a_worker_that_ends_at_every_file_is_not_asked_about_all_of_them() {
    let (place, server) = place();
    for n in 0..101 {
        let mut file = shape(&[BOX]);
        if n > 49 {
            file["exitAbove"] = 0.into();
        }
        place.write_shape(&format!("L1_b{n:03}"), file);
    }
    let (code, out, err) = server.done("score --why");
    assert_eq!((code, out.lines().count()), (1, 50));
    assert_eq!(err.lines().count(), 9, "{err}");
    assert!(
        err.ends_with("a worker failed at 8 files in a row: 43 more were not asked about\n"),
        "{err}"
    );
}

#[test]
fn the_client_asks_once_which_scores_are_old_and_then_for_each_of_those() {
    let place = Place::new(6);
    write_survey(&place);
    let _server = place.server_for_client();
    let mut scored = shape(&[BOX]);
    scored["comparison"] = json!({ "points": 1 });
    place.write_shape("L1_done", scored);
    place.write_shape("L1_a", shape(&[BOX]));
    place.write_shape("L1_b", shape(&[BOX]));
    let asked = || {
        let asks = lines(&place.at("asks"));
        let of = |kind: &str| asks.iter().filter(|ask| *ask == kind).count();
        [of("score-stale"), of("score-hold"), of("score-write")]
    };
    let (code, out, err) = client(&place, "score --stale --dry-run", None, None);
    assert_eq!((code, err.as_str()), (0, ""), "{out}");
    let head = "L1_a.json: not scored\nL1_b.json: not scored\n2 to score\nL1_a.json: on ";
    assert!(out.starts_with(head), "{out}");
    assert_eq!(out.lines().count(), 5, "{out}");
    assert_eq!(asked(), [1, 2, 2]);

    // one that cannot be asked about is told, and the others are scored
    let mut gone = shape(&[BOX]);
    gone["isGone"] = true.into();
    place.write_shape("L1_gone", gone);
    let (code, out, err) = client(&place, "score --stale", None, None);
    assert_eq!(code, 1);
    assert_eq!(err, "L1_gone.json: the data has no building of that id\n");
    assert!(out.contains("\n2 to score\n"), "{out}");
    assert_eq!(asked(), [2, 4, 4]);

    let (code, out, _) = client(&place, "score --stale a done", None, None);
    assert_eq!((code, out.as_str()), (0, "0 to score\n"));
    assert_eq!(asked(), [3, 4, 4]);
    // of one alone its own refusal is all there is
    let (code, out, err) = client(&place, "score --stale gone", None, None);
    assert_eq!((code, out.as_str()), (1, ""));
    assert!(err.starts_with("L1_gone.json: "), "{err}");
}

#[test]
fn of_a_building_with_no_file_the_plain_shape_is_scored() {
    let (place, server) = place();
    let (code, out, err) = server.done("score made");
    assert_eq!((code, err.as_str()), (0, ""), "{out}");
    line_of(&out, "  plain");
    line_of(&out, "no shape file yet: run new");
    assert_eq!(
        fs::read_dir(place.at("tree/pipeline/towers"))
            .unwrap()
            .count(),
        0
    );
    let asks = lines(&place.at("asks"));
    assert!(asks.iter().all(|ask| !ask.starts_with("score")), "{asks:?}");
}

/// What a verdict takes of a packet, in the folder.
fn write_packet(folder: &Path, bid: &str) {
    fs::create_dir_all(folder).unwrap();
    let packet = json!({
        "bid": bid, "evidence": "lidar", "patches": [], "walls_off": [], "shared": [],
        "hashes": { "shape": "aa", "outside": "bb", "points": "cc" }
    });
    fs::write(folder.join("review.json"), packet.to_string()).unwrap();
}

#[test]
fn a_verdict_is_written_by_the_packet_of_its_folder() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let words = "verdict made fix --why x --date 2026-12-29";
    let (code, out, err) = server.done(words);
    assert_eq!((code, out.as_str()), (2, ""));
    let own = place.at(WORK).join("review");
    let said = format!(
        "no review.json in {}: run scripts/assay review made first\n",
        own.display()
    );
    assert_eq!(err, said);

    // one of a name in each place, to tell which was read
    write_packet(&own, "own");
    write_packet(&place.at("tree/packets/made"), "of-id");
    write_packet(&place.at("tree/packets/case-1"), "of-name");
    for (work, bid) in [
        ("", "own"),
        (" --work packets", "of-id"),
        (" --work packets/case-1", "of-name"),
    ] {
        let (code, out, err) = server.done(&format!("{words}{work}"));
        assert_eq!((code, err.as_str()), (0, ""));
        assert_eq!(out, "L1_made.json: fix by agent, 2026-12-29\n");
        let text = fs::read_to_string(place.at(FILE)).unwrap();
        let file: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(file["review"]["packet"]["bid"], bid);
    }
}

#[test]
fn a_packet_that_is_none_is_refused_by_its_name() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let folder = place.at("tree/packets");
    fs::create_dir_all(&folder).unwrap();
    let path = folder.join("review.json");
    let refused = |said: &str| {
        let (code, _, err) = server.done("verdict made draw --why x --work packets");
        assert_eq!(code, 2, "{err}");
        assert!(err.starts_with(path.to_str().unwrap()), "{err}");
        assert!(err.contains(said), "{err}");
    };
    fs::write(&path, "{\"bid\": \"made\"}").unwrap();
    refused("no packet (missing field");
    fs::remove_file(&path).unwrap();
    let made = Command::new("mkfifo").arg(&path).status();
    assert!(made.unwrap().success());
    refused("no packet (it is no regular file)");
}

#[test]
fn a_file_that_changed_while_it_was_judged_is_left_alone() {
    let (place, server) = place();
    let gate = Gate(place.at("gate"));
    let marks = place.at("marks");
    let mut text = shape(&[BOX]);
    text["hold"] = gate.0.to_str().into();
    text["mark"] = marks.to_str().into();
    place.write_shape(NAME, text);
    write_packet(&place.at(WORK).join("review"), "made");
    let mut client = server.asked("verdict made draw --why x");
    wait_until(|| lines(&marks).len() == 1);
    let edited = shape(&[[-10.0, -10.0, 0.0, 10.0, 10.0, 49.0]]).to_string();
    fs::write(place.at(FILE), &edited).unwrap();
    gate.open();
    let (code, _, err) = last(&mut client);
    assert_eq!(code, 1);
    assert!(err.contains("L1_made.json: changed while"), "{err}");
    assert_eq!(fs::read_to_string(place.at(FILE)).unwrap(), edited);
}

/// The server may have been started in another zone, and on another day.
#[test]
fn the_date_of_a_verdict_is_the_clients_day() {
    let place = Place::new(1);
    let _server = place.server_for_client();
    place.write_shape(NAME, shape(&[BOX]));
    write_packet(&place.at(WORK).join("review"), "made");
    // 26 hours apart, so it is never one day in both
    let days = ["UTC-14", "UTC+12"].map(|zone| {
        let zone = [("TZ", zone.to_owned())];
        let words = "verdict made draw --why x --date 2001-01-01";
        let (code, out, err) = client_with(&place, words, None, None, &zone);
        assert_eq!((code, err.as_str()), (0, ""));
        out.trim_end().rsplit(' ').next().unwrap().to_owned()
    });
    assert!(days[0] > days[1], "{days:?}");
    assert!(days[1].starts_with("20") && days[1].len() == 10, "{days:?}");
    assert_ne!(days[1], "2001-01-01");
}

#[test]
fn a_look_draws_what_is_asked_and_says_where() {
    let (place, server) = place();
    // without a file the points alone
    let (code, out, err) = server.done("look made roof --above 20 --work roofs");
    assert_eq!((code, err.as_str()), (0, ""));
    let path = place.at("tree/roofs/roof.png");
    assert_eq!(
        out.lines().last(),
        Some(format!("roof: {}", path.display()).as_str())
    );
    picture(&path);

    place.write_shape(NAME, shape(&[BOX]));
    for (words, name) in [
        ("slices --z 5 40.5 49 --half 0.5", "slices"),
        ("sides", "sides"),
        ("3d --plain", "3d"),
    ] {
        let (code, out, err) = server.done(&format!("look made {words}"));
        assert_eq!((code, err.as_str()), (0, ""), "{words}: {out}");
        picture(&place.at(WORK).join(format!("{name}.png")));
    }
    let with = picture(&place.at(WORK).join("3d.png"));
    server.done("look made 3d");
    assert_ne!(picture(&place.at(WORK).join("3d.png")), with);
    // the plain shape is read once
    server.done("look made 3d --plain");
    let asks = lines(&place.at("asks"));
    // of each look with a file its shape, and once the plain one
    assert_eq!(
        asks.iter().filter(|ask| *ask == "meshes").count(),
        6,
        "{asks:?}"
    );
}

#[test]
fn a_question_is_answered_in_one_line_of_json() {
    let (_place, server) = place();
    let ask = |words: &str| -> Value {
        let (code, out, err) = server.done(&format!("ask made {words}"));
        assert_eq!((code, err.as_str()), (0, ""), "{words}");
        assert_eq!(out.lines().count(), 1, "{out}");
        serde_json::from_str(&out).unwrap()
    };
    // without a file the frame is the first draft's: a quarter turn of a square makes no difference
    let near = ask("near 10 -10 10 10 --within 0.5 --z 5 40");
    assert!(number(&near["count"]) > 1000.0, "{near}");
    assert!(number(&near["offset"]["median"]).abs() < 0.05, "{near}");
    assert_eq!(
        near["zRange"][0].as_f64().map(f64::round),
        Some(5.0),
        "{near}"
    );
    let wide = ask("near 10 -10 10 10");
    assert!(number(&wide["count"]) > number(&near["count"]));
    let within = ask("box -9 -9 45 9 9 55");
    assert_eq!(within["heights"]["median"], 50.0, "{within}");
    let height = ask("height 0 0 --radius 1");
    assert_eq!(height["highest"], 50.0, "{height}");
    let section = ask("section 25 --half 1");
    let area = number(&section["withPoints"]["area"]);
    assert!((area - 400.0).abs() < 10.0, "{section}");
}

#[test]
fn a_list_of_questions_is_answered_line_by_line_and_a_bad_one_in_its_place() {
    let (_place, server) = place();
    let single = ["height 0 0", "section 25 --half 1"].map(|question| {
        let (code, out, _) = server.done(&format!("ask made {question}"));
        assert_eq!(code, 0);
        out
    });
    let list = "# the roof\n\n  height 0 0\nheight 0\r\nbox 1 1 9 0 0 5\n   # and a plan\n\
                section 25 --half 1\n";
    let (code, out, err) = server.done_with("ask made -", list);
    assert_eq!(code, 2, "{out}{err}");
    assert_eq!(
        err,
        "2 of 4 questions have an error in place of an answer\n"
    );
    let lines: Vec<&str> = out.split_inclusive('\n').collect();
    assert_eq!(lines.len(), 4, "{out}");
    assert_eq!([lines[0], lines[3]], [&single[0], &single[1]]);
    let error = |line: &str| -> Value { serde_json::from_str(line).unwrap() };
    assert_eq!(
        error(lines[1]),
        json!({ "asked": "height 0", "error": "height wants 2 numbers (x y), not 1 of them" })
    );
    // one that only the points' answer refuses
    let low = error(lines[2]);
    assert_eq!(low["asked"], "box 1 1 9 0 0 5");
    assert!(low["error"].as_str().unwrap().contains("low"), "{low}");
    // one job each for the two before, and one for the list
    assert!(server.status().contains("  3 done"), "{}", server.status());

    let (code, out, err) = server.done_with("ask made -", "height 0 0");
    assert_eq!((code, out, err), (0, single[0].clone(), String::new()));
    let (code, out, err) = server.done_with("ask bare -", "height 0 0\nheight 0 0\n");
    assert_eq!((code, out.as_str()), (2, ""));
    assert!(err.contains("no survey evidence (LiDAR)"), "{err}");
}

#[test]
fn profile_and_walls_are_told_and_a_doubted_shift_with_them() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let (code, out, err) = server.done("profile made --step 10");
    assert_eq!((code, err.as_str()), (0, ""));
    assert!(
        out.starts_with("note: this building's LiDAR-to-footprint shift is doubted"),
        "{out}"
    );
    assert!(out.contains("top 50.0 m"), "{out}");
    let (code, out, err) = server.done("walls made 5 45 --turn 0 --tol 0.5 --all");
    assert_eq!((code, err.as_str()), (0, ""));
    assert!(
        out.contains("x =   10.0") || out.contains("x =   -10.0"),
        "{out}"
    );
    // nothing of the box is narrow or small
    assert!(!out.contains("left out"), "{out}");
}

#[test]
fn a_photo_is_drawn_and_a_year_without_one_is_said() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let said = "the City has no 2024 photo here\n";
    assert_eq!(
        server.done("photo made --year 2024"),
        (1, said.into(), String::new())
    );
    let tile = grey_tile();
    place
        .web
        .files
        .lock()
        .unwrap()
        .insert("/p2023_rgb8cm/19/".into(), tile);
    let (code, out, _) = server.done("photo made --year 2023 2024 --margin 5");
    let path = place.at(WORK).join("photo-2023.png");
    assert_eq!(
        (code, out),
        (0, format!("photo-2023: {}\n{said}", path.display()))
    );
    picture(&path);
    let count = || {
        place
            .web
            .asked
            .lock()
            .unwrap()
            .iter()
            .filter(|url| url.contains("p2023"))
            .count()
    };
    let asked = count();
    // both years are given unless one is asked for, and the tiles are kept for every worktree
    let no_2025 = "the City has no 2025 photo here\n";
    assert_eq!(
        server.done("photo made --margin 5"),
        (
            0,
            format!("photo-2023: {}\n{no_2025}", path.display()),
            String::new()
        )
    );
    let other = place.at("other");
    fs::create_dir_all(other.join("pipeline/towers")).unwrap();
    fs::copy(place.at(FILE), other.join("pipeline/towers/L1_made.json")).unwrap();
    let mut client = server.asked_from(&other, "photo made --margin 5");
    assert_eq!(last(&mut client).0, 0);
    assert_eq!(count(), asked);
    // a building's folder has the picture alone
    let kept: Vec<_> = fs::read_dir(place.at(WORK)).unwrap().collect();
    assert_eq!(kept.len(), 1, "{kept:?}");
    // beside the infrared tiles, whose place is the pipeline's
    let tiles = place.at("imagery/sf-rgb-2023/19").read_dir().unwrap();
    assert!(tiles.count() > 0);
    // a year that the City does not have leaves nothing
    assert!(!place.at("imagery/sf-rgb-2024").exists());
}

#[test]
fn a_photo_that_is_no_image_is_an_error() {
    let (place, server) = place();
    let page = b"<html>try later</html>".to_vec();
    place
        .web
        .files
        .lock()
        .unwrap()
        .insert("tile.sf.gov".into(), page);
    let (code, _, err) = server.done("photo made");
    assert_eq!(code, 2);
    assert!(err.contains("not an image: try again later"), "{err}");
}

/// A photo's tile of one colour, 2 pixels on a side.
fn grey_tile() -> Vec<u8> {
    let mut tile = Vec::new();
    let mut encoder = png::Encoder::new(&mut tile, 2, 2);
    encoder.set_color(png::ColorType::Rgb);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&[200; 12]).unwrap();
    writer.finish().unwrap();
    tile
}

#[test]
fn a_photo_is_told_though_another_year_fails_and_so_is_what_it_lacks() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    let page = b"<html>try later</html>".to_vec();
    let serve = |files: &[(&str, Vec<u8>)]| {
        let files = files
            .iter()
            .map(|(at, file)| ((*at).to_owned(), file.clone()));
        *place.web.files.lock().unwrap() = files.collect();
    };
    serve(&[("/p2023_rgb8cm/19/", grey_tile()), ("/p2025_rgb8cm/", page)]);
    let (code, out, err) = server.done("photo made --year 2025 2023 --margin 60");
    assert_eq!(code, 2, "{out}{err}");
    assert!(out.starts_with("photo-2023: "), "{out}");
    assert!(err.starts_with("no photo of 2025: "), "{err}");
    // the City has one column of tiles and not the others
    let first = place.web.asked.lock().unwrap()[0].clone();
    let column = first.rsplit('/').nth(1).unwrap().to_owned();
    serve(&[(&format!("/p2021_rgb8cm/19/{column}/"), grey_tile())]);
    let (code, out, _) = server.done("photo made --year 2021 --margin 60");
    assert_eq!(code, 0, "{out}");
    assert!(out.contains("  the City has no 2021 photo of "), "{out}");
    assert!(out.contains("white in the picture"), "{out}");
}

#[test]
fn a_photo_is_fetched_without_a_slot() {
    let place = Place::new(1);
    write_survey(&place);
    let server = place.server("a");
    let gate = Gate(place.at("gate"));
    let marks = place.at("marks");
    let mut held = shape(&[BOX]);
    held["hold"] = gate.0.to_str().into();
    held["mark"] = marks.to_str().into();
    place.write_shape(NAME, held);
    // the one slot there is
    let mut held = server.asked("try made");
    wait_until(|| lines(&marks).len() == 1);
    let photo = [("/p2023_rgb8cm/19/".to_owned(), grey_tile())];
    place.web.files.lock().unwrap().extend(photo);
    let mut photo = server.asked("photo made");
    wait_until(|| place.at("imagery/sf-rgb-2023").is_dir());
    assert!(!place.at(WORK).join("photo-2023.png").exists());
    gate.open();
    assert_eq!(last(&mut held).0, 0);
    assert_eq!(last(&mut photo).0, 0);
}

/// Every wait is told at once at these servers.
#[test]
fn a_call_that_waits_for_the_citys_photos_is_told_so_once_and_counted() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    // the city is there from here on
    assert_eq!(server.done("try made").0, 0);
    let photos = ["/p2023_rgb8cm/19/", "/p2025_rgb8cm/19/"];
    let photos = photos.map(|at| (at.to_owned(), grey_tile()));
    place.web.files.lock().unwrap().extend(photos);
    let gate = Gate(place.at("gate"));
    *place.web.gate.lock().unwrap() = Some(gate.0.clone());
    assert!(server.status().contains("  0 waiting for photos  "));

    let words = "photo made --year 2023 2025 --margin 60";
    let mut client = server.asked(words);
    // of both years, with none come yet
    let left = fetching(&mut client);
    let status = server.status();
    assert!(status.contains("0 running  0 waiting  1 done"), "{status}");
    assert!(status.contains("  1 waiting for photos  "), "{status}");
    gate.open();
    let end = next(&mut client);
    assert!(matches!(end, Reply::Done { code: 0, .. }), "{end:?}");
    assert_eq!(place.web.asked.lock().unwrap().len(), left);
    assert!(server.status().contains("  0 waiting for photos  "));

    // with every tile in the store there is no wait to tell of
    let end = next(&mut server.asked(words));
    assert!(matches!(end, Reply::Done { code: 0, .. }), "{end:?}");
}

#[test]
fn a_shape_file_that_is_no_regular_file_is_refused_by_its_name() {
    let (place, server) = place();
    let made = Command::new("mkfifo").arg(place.at(FILE)).status();
    assert!(made.unwrap().success());
    for words in [
        "try made",
        "look made slices",
        "score made",
        "verdict made draw --why x",
        "photo made",
        "fold made",
    ] {
        let (code, _, err) = server.done(words);
        assert_eq!(code, 2, "{words}: {err}");
        assert!(
            err.contains("L1_made.json: no shape file: it is no regular file"),
            "{err}"
        );
    }
}

#[test]
fn a_replaced_building_that_is_not_there_does_not_hide_the_other_faults() {
    let (place, server) = place();
    let mut wrong = shape(&[[-10.0, -10.0, 0.0, 15.0, 10.0, 50.0]]);
    wrong["replaces"] = json!([{ "bid": "gone", "why": "one building" }]);
    place.write_shape(NAME, wrong);
    let (code, out, err) = server.done("try made");
    assert_eq!((code, err.as_str()), (1, ""), "{out}");
    line_of(&out, "  FAULT made replaces gone");
    line_of(&out, "  FAULT a box stands 5.00 m past");
    line_of(
        &out,
        "nothing is measured before `replaces` names buildings that are there",
    );
}

#[test]
fn the_list_is_the_workers_and_its_notes_go_beside() {
    let (_place, server) = place();
    let (code, out, err) = server.done("list");
    assert_eq!(
        (code, out.as_str(), err.as_str()),
        (0, "0 to model\n", "not read: a made one\n")
    );
    assert_eq!(server.done("list --json").1, "[]\n");
    assert_eq!(server.done("list L1").1, "L1  50.0 m  lots L1  no file\n");
}

#[test]
fn what_cannot_be_taken_is_refused_with_the_reason() {
    let (place, server) = place();
    for (words, code, said) in [
        ("try 9999999", 2, "no building or lot 9999999"),
        (
            "try two",
            2,
            "lot two has 2 towers; give the building's id:\n  a  60.0 m\n  b",
        ),
        ("try made", 2, "made has no shape file"),
        ("try", 2, "usage: scripts/assay"),
        ("carve made", 2, "usage: scripts/assay"),
        ("check made", 2, "usage: scripts/assay"),
        ("start", 2, "usage: scripts/assay"),
        ("try made --fix", 2, "try does not take --fix"),
        ("list --fix", 2, "usage: scripts/assay"),
        ("list L1 --json", 2, "list does not take --json"),
        ("new made again", 2, "new does not take again"),
        ("fold", 2, "usage: scripts/assay"),
        ("fold made --all", 2, "fold does not take --all"),
        ("score", 2, "usage: scripts/assay"),
        ("score --dry-run", 2, "usage: scripts/assay"),
        ("score made --all", 2, "usage: scripts/assay"),
        ("score made --fix", 2, "score does not take --fix"),
        ("verdict made", 2, "verdict wants one of draw, fix"),
        ("verdict made draw", 2, "verdict wants --why"),
        ("verdict made draw --why x", 2, "made has no shape file"),
        ("profile made --work", 2, "--work wants a folder"),
        ("profile made --step", 2, "--step wants a number"),
        (
            "profile made --step six",
            2,
            "--step wants a number, not six",
        ),
        ("look made", 2, "look wants one of slices, sides, roof, 3d"),
        (
            "look made top",
            2,
            "look wants one of slices, sides, roof, 3d, not top",
        ),
        ("look made slices --z", 2, "--z wants a number"),
        ("ask made", 2, "usage: scripts/assay ask"),
        (
            "ask made near 1 2 3",
            2,
            "near wants 4 numbers (x0 y0 x1 y1)",
        ),
        (
            "ask made height 1 2 --radius 0",
            2,
            "radius is 0: it has to be over 0",
        ),
        (
            "ask made box 5 0 0 1 1 1",
            2,
            "low 5 is above high 1 along x",
        ),
        ("walls made 5", 2, "walls wants 2 numbers (z0 z1)"),
        (
            "walls made 5 NaN",
            2,
            "walls wants 2 numbers (z0 z1), not NaN",
        ),
        ("photo made --year soon", 2, "--year wants a year, not soon"),
    ] {
        let (found, out, err) = server.done(words);
        assert_eq!((found, out.as_str()), (code, ""), "{words}: {err}");
        assert!(err.contains(said), "{words}: {err}");
    }
    assert!(
        !place.at("tree/pipeline/.cache").exists(),
        "a refusal leaves no folder"
    );
}

/// The City's photos of both years, all grey.
fn serve_photos(place: &Place) {
    let tiles = ["/p2023_rgb8cm/19/", "/p2025_rgb8cm/19/"].map(|at| (at.to_owned(), grey_tile()));
    place.web.files.lock().unwrap().extend(tiles);
}

fn in_folder(folder: &Path) -> Vec<String> {
    let entries = fs::read_dir(folder).unwrap();
    let mut names: Vec<String> = entries
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// Half of the box is drawn too low, so there is a place where the points stand over the model.
const LOW: [f64; 6] = [0.0, -10.0, 0.0, 10.0, 10.0, 30.0];
const HALF: [f64; 6] = [-10.0, -10.0, 0.0, 0.0, 10.0, 50.0];

#[test]
fn a_review_draws_the_model_its_places_and_both_photos_and_answers_what_was_found() {
    let (place, server) = place();
    let mut made = shape(&[HALF, LOW]);
    made["guesses"] = json!([{ "what": "a roof", "why": "made" }]);
    place.write_shape(NAME, made);
    serve_photos(&place);
    let folder = place.at(WORK).join("review");
    // an earlier packet had more places, and someone keeps a note there
    fs::create_dir_all(&folder).unwrap();
    for name in ["patch-9-survey.png", "review.json", "note.txt"] {
        fs::write(folder.join(name), "old").unwrap();
    }
    let (code, out, err) = server.done("review made");
    assert_eq!((code, err.as_str()), (0, ""));
    let found: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(found["folder"], folder.to_str().unwrap());
    assert_eq!(found["bid"], "made");
    assert_eq!(found["held"]["guesses"][0]["what"], "a roof");
    assert_eq!(found["drawn"], "The map draws the model: made");
    let patch = &found["patches"][0];
    assert_eq!(patch["kind"], "missing");
    assert_eq!(patch["asked"], true);
    assert!(
        (number(&patch["survey_top_m"]) - 50.0).abs() < 0.5,
        "{patch}"
    );
    let pictures = [
        "patch-1-aerial.png",
        "patch-1-survey.png",
        "photo-2023.png",
        "photo-2025.png",
        "round.png",
        "sheet.png",
        "street.png",
    ];
    let expected = [&["note.txt"][..], &pictures].concat();
    assert_eq!(in_folder(&folder), expected);
    for name in pictures {
        picture(&folder.join(name));
    }
    // no measure of the whole is among what is told
    for word in ["error", "score"] {
        assert!(!out.contains(word), "{word}: {out}");
    }
}

#[test]
fn a_reviews_name_is_its_folder_and_stands_on_its_pictures() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[BOX]));
    serve_photos(&place);
    let packets = place.at("tree/packets");
    for (words, is_drawn_told) in [
        ("review made --work packets", true),
        ("review made --as case-1 --work packets", false),
    ] {
        let (code, out, _) = server.done(words);
        assert_eq!(code, 0);
        let found: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(found["drawn"].is_string(), is_drawn_told, "{words}");
    }
    assert_eq!(in_folder(&packets), ["case-1", "made"]);
    for name in in_folder(&packets.join("made")) {
        let [plain, named] = ["made", "case-1"].map(|of| picture(&packets.join(of).join(&name)));
        assert!(plain.rgb != named.rgb, "{name} has the id");
    }
}

#[test]
fn a_neighbours_shape_on_the_same_ground_is_drawn_beside_the_model() {
    let (place, server) = place();
    let mut made = shape(&[BOX]);
    place.write_shape(NAME, made.clone());
    serve_photos(&place);
    let round = place.at(WORK).join("review/round.png");
    assert_eq!(server.done("review made").0, 0);
    let alone = picture(&round);
    place.write_shape("L2_beside", shape(&[[8.0, -10.0, 0.0, 20.0, 10.0, 30.0]]));
    made["shared"] = json!([{
        "bid": "beside", "name": "L2_beside.json", "m2": 40.0, "widthM": 2.0, "places": 1,
        "bounds": [8.0, -10.0, 10.0, 10.0], "heights": [0.0, 30.0]
    }]);
    place.write_shape(NAME, made);
    let (code, out, err) = server.done("review made");
    assert_eq!((code, err.as_str()), (0, ""));
    let found: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(found["shared"][0]["areaM2"], 40.0);
    assert!(picture(&round).rgb != alone.rgb);
}

#[test]
fn no_packet_is_made_of_a_shape_with_a_fault_or_without_a_survey_or_when_a_photo_fails() {
    let (place, server) = place();
    place.write_shape(NAME, shape(&[[-10.0, -10.0, 0.0, 15.0, 10.0, 50.0]]));
    let (code, out, err) = server.done("review made");
    assert_eq!((code, out.as_str()), (1, ""));
    assert!(err.contains("scripts/assay try made says why"), "{err}");
    place.write_shape("L1_bare", shape(&[BOX]));
    let (code, _, err) = server.done("review bare");
    assert_eq!(code, 2);
    assert!(err.contains("bare: no survey evidence (LiDAR)"), "{err}");
    place.write_shape(NAME, shape(&[BOX]));
    let page = b"<html>try later</html>".to_vec();
    let page = [("tile.sf.gov".to_owned(), page)];
    place.web.files.lock().unwrap().extend(page);
    let (code, out, err) = server.done("review made");
    assert_eq!((code, out.as_str()), (2, ""));
    assert!(err.contains("not an image: try again later"), "{err}");
    for bid in ["made", "bare"] {
        assert!(!place.at(WORK).with_file_name(bid).join("review").exists());
    }
}

/// Whoever opens the folder would take the pictures there for those of the model as it is now.
#[test]
fn a_review_that_is_refused_or_fails_leaves_no_earlier_packet() {
    let (place, server) = place();
    let own = place.at(WORK).join("review");
    let named = place.at("tree/packets/case-1");
    let earlier = [
        "review.json",
        "review.txt",
        "sheet.png",
        "patch-3-aerial.png",
        "photo-2023.png",
    ];
    let others = [
        "mine.png",
        "note.txt",
        "patch-01-survey.png",
        "patch-1-survey copy.png",
        "photo-1.png",
        "photo-20260101.png",
        "review.txt.old",
    ];
    let check = |folder: &Path, words: &str, code: i32| {
        fs::create_dir_all(folder).unwrap();
        for name in earlier.iter().chain(&others) {
            fs::write(folder.join(name), "old").unwrap();
        }
        let (found, out, _) = server.done(words);
        assert_eq!((found, out.as_str()), (code, ""), "{words}");
        assert_eq!(in_folder(folder), others, "{words}");
    };
    let of_name = "review made --as case-1 --work packets";
    check(&own, "review made", 2);
    check(&named, "review 9 --as case-1 --work packets", 2);
    fs::write(place.at(FILE), "{").unwrap();
    check(&own, "review made", 1);
    place.write_shape(NAME, shape(&[[-10.0, -10.0, 0.0, 15.0, 10.0, 50.0]]));
    check(&own, "review made", 1);
    check(&named, of_name, 1);
    place.write_shape(NAME, shape(&[BOX]));
    let page = [("tile.sf.gov".to_owned(), b"<html>".to_vec())];
    place.web.files.lock().unwrap().extend(page);
    check(&own, "review made", 2);
}

/// The checks of others go on while a review waits for the City.
#[test]
fn a_reviews_photos_are_fetched_without_a_slot() {
    let place = Place::new(1);
    write_survey(&place);
    let server = place.server("a");
    place.write_shape(NAME, shape(&[BOX]));
    serve_photos(&place);
    let gate = Gate(place.at("gate"));
    *place.web.gate.lock().unwrap() = Some(gate.0.clone());
    let mut review = server.asked("review made");
    wait_until(|| !place.web.asked.lock().unwrap().is_empty());
    assert_eq!(server.done("try made").0, 0);
    gate.open();
    assert_eq!(last(&mut review).0, 0);
}

/// What the program itself ends with, prints and says but for its waits, run in the worktree of the
/// place. It finds the server of `Place::server_for_client`.
fn client(
    place: &Place,
    words: &str,
    key: Option<&str>,
    port: Option<u16>,
) -> (i32, String, String) {
    client_with(place, words, key, port, &[])
}

/// The same with more in its environment.
fn client_with(
    place: &Place,
    words: &str,
    key: Option<&str>,
    port: Option<u16>,
    more: &[(&str, String)],
) -> (i32, String, String) {
    let mut command = Command::new(env!("CARGO_BIN_EXE_assay"));
    command
        .arg("--worktree")
        .arg(place.at("tree"))
        .args(words.split(' '))
        .current_dir(place.at("tree"))
        .env("SFH_CACHE_DIR", place.folder.path())
        .env_remove("TYPESAFE_API_KEY")
        .env_remove("SFH_ASSAY_JEV_PORT")
        .envs(key.map(|key| ("TYPESAFE_API_KEY", key)))
        .envs(port.map(|port| ("SFH_ASSAY_JEV_PORT", port.to_string())))
        .envs(more.iter().cloned());
    let said = command.output().unwrap();
    let [out, err] = [said.stdout, said.stderr].map(|text| String::from_utf8(text).unwrap());
    // the made server tells of a wait at once
    let told = err.split_inclusive('\n');
    let err = told
        .filter(|line| !line.starts_with("waiting for"))
        .collect();
    (said.status.code().unwrap(), out, err)
}

/// What is said while something stands in for the service.
fn stands_in(port: u16) -> String {
    format!(
        "SFH_ASSAY_JEV_PORT is set: port {port} of this machine answers what stands at a place, not \
         Jev\n"
    )
}

/// The service's answer, with what is left of the share on another choice.
fn answer(what: &str, share: f64) -> String {
    let other = if what == "roof" { "tree" } else { "roof" };
    json!({ "model": "jev-1.16.0", "answers": { "what": {
        "type": "choice", "choice": what, "probabilities": { what: share, other: 1.0 - share }
    } } })
    .to_string()
}

fn jev(status: u16, answer: &str) -> u16 {
    heard_jev(status, answer).0
}

/// A service on a port of its own that gives every request this answer, for as long as the test
/// runs, and the head of each request.
fn heard_jev(status: u16, answer: &str) -> (u16, Receiver<String>) {
    let (heard, heads) = channel();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let long = answer.len();
    let head = format!("HTTP/1.1 {status} So\r\nContent-Length: {long}\r\nConnection: close");
    let answer = format!("{head}\r\n\r\n{answer}");
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0;
            let mut head = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                head += &line;
                let line = line.trim_end().to_lowercase();
                if let Some(given) = line.strip_prefix("content-length: ") {
                    length = given.parse().unwrap();
                }
                if line.is_empty() {
                    break;
                }
            }
            reader.read_exact(&mut vec![0; length]).unwrap();
            // the test may be done with them
            let _ = heard.send(head);
            stream.write_all(answer.as_bytes()).unwrap();
        }
    });
    (port, heads)
}

fn packet(place: &Place, name: &str) -> (Value, String) {
    let read = |file: &str| {
        let path = place.at("tree/packets").join(name).join(file);
        fs::read_to_string(&path).unwrap_or_else(|why| panic!("{}: {why}", path.display()))
    };
    let data = serde_json::from_str(&read("review.json")).unwrap();
    (data, read("review.txt"))
}

#[test]
fn a_place_that_cannot_be_asked_about_stays_unexplained_in_a_whole_packet() {
    let place = Place::new(6);
    write_survey(&place);
    let _server = place.server_for_client();
    place.write_shape(NAME, shape(&[HALF, LOW]));
    serve_photos(&place);
    let words = "review made --as case-1 --work packets";
    let tree = fs::canonicalize(place.at("tree")).unwrap();
    let folder = tree.join("packets/case-1");
    let whole = format!("review: {}\n", folder.display());
    let (code, out, err) = client(&place, words, None, None);
    assert_eq!((code, &out), (2, &whole), "{err}");
    let told = format!("not asked: run it as jev with-key -- scripts/assay {words}\n");
    assert_eq!(err, told);
    let (data, text) = packet(&place, "case-1");
    let patch = &data["patches"][0];
    assert_eq!(
        (&patch["asked"], &patch["excused"]),
        (&json!(true), &json!(false))
    );
    assert!(patch.get("named").is_none(), "{patch}");
    assert!(text.contains(": unexplained, not asked\n"), "{text}");
    assert!(folder.join("patch-1-aerial.png").exists());

    // refused: the same, with the reason and without the key
    let port = jev(401, "the key stand-in is of nobody");
    let (code, out, err) = client(&place, words, Some("made-key-1"), Some(port));
    assert_eq!((code, &out), (2, &whole), "{err}");
    assert!(
        err.contains("made: 1 of 1 places not asked: it answered 401"),
        "{err}"
    );
    assert!(
        !err.contains("made-key-1") && !err.contains("stand-in"),
        "{err}"
    );
    let (data, _) = packet(&place, "case-1");
    assert_eq!(data["patches"][0]["excused"], false);
    assert!(data["patches"][0].get("named").is_none());

    // nothing to ask
    place.write_shape(NAME, shape(&[BOX]));
    let (code, out, err) = client(&place, words, None, None);
    assert_eq!((code, &out, err.as_str()), (0, &whole, ""));
}

#[test]
fn what_stands_at_a_place_is_in_the_packet_and_may_excuse_it() {
    let place = Place::new(6);
    write_survey(&place);
    let _server = place.server_for_client();
    place.write_shape(NAME, shape(&[HALF, LOW]));
    serve_photos(&place);
    for (what, share, is_excused, told) in [
        ("tree", 0.97, true, ": excused, tree (0.97)\n"),
        ("tree", 0.55, false, ": unexplained, tree (0.55)\n"),
        ("roof", 1.0, false, ": unexplained, roof (1.00)\n"),
    ] {
        let port = jev(200, &answer(what, share));
        let words = "review made --work packets";
        let (code, _, err) = client(&place, words, Some("made-key-1"), Some(port));
        assert_eq!((code, err), (0, stands_in(port)));
        let (data, text) = packet(&place, "made");
        let patch = &data["patches"][0];
        assert_eq!(patch["named"], json!({ "what": what, "share": share }));
        assert_eq!(patch["excused"], is_excused);
        assert!(text.contains(told), "{told}: {text}");
        assert!(!format!("{data}{text}").contains("made-key-1"));
    }
}

#[test]
fn an_answer_of_another_model_leaves_the_place_unexplained() {
    let place = Place::new(6);
    write_survey(&place);
    let _server = place.server_for_client();
    place.write_shape(NAME, shape(&[HALF, LOW]));
    serve_photos(&place);
    let port = jev(200, &answer("tree", 0.97).replace("1.16", "1.17"));
    let words = "review made --work packets";
    let (code, _, err) = client(&place, words, Some("made-key-1"), Some(port));
    assert_eq!(code, 2, "{err}");
    let why = "made: 1 of 1 places not asked: its answer cannot be read";
    assert!(err.contains(why), "{err}");
    let (data, text) = packet(&place, "made");
    assert_eq!(data["patches"][0]["excused"], false);
    assert!(text.contains(": unexplained, not asked\n"), "{text}");
}

#[test]
fn what_stands_in_for_the_service_gets_no_key_and_is_told_of() {
    let place = Place::new(6);
    write_survey(&place);
    let _server = place.server_for_client();
    place.write_shape(NAME, shape(&[HALF, LOW]));
    serve_photos(&place);
    let words = "review made --work packets";
    let not_jevs = "The answers are not Jev's: something on this machine stood in for it";
    let (port, heard) = heard_jev(200, &answer("tree", 0.97));
    let (proxy, proxied) = heard_jev(200, "");
    let to_proxy = ["ALL_PROXY", "HTTPS_PROXY", "HTTP_PROXY", "http_proxy"]
        .map(|name| (name, format!("http://127.0.0.1:{proxy}")));
    let (code, _, err) = client_with(&place, words, Some("made-key-1"), Some(port), &to_proxy);
    assert_eq!((code, err), (0, stands_in(port)));
    let head = heard.try_recv().unwrap().to_lowercase();
    assert!(
        head.contains("authorization: bearer stand-in\r\n"),
        "{head}"
    );
    assert!(!head.contains("made-key-1"), "{head}");
    assert!(proxied.try_recv().is_err());
    let (data, text) = packet(&place, "made");
    assert!(text.contains(not_jevs), "{text}");
    assert_eq!(data["standIn"], true);

    // without it the packet says no such thing
    let (code, _, _) = client(&place, words, None, None);
    let (data, text) = packet(&place, "made");
    assert_eq!(code, 2);
    assert!(!text.contains("not Jev's"), "{text}");
    assert!(data.get("standIn").is_none(), "{data}");
}
