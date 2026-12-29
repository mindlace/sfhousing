//! Jobs of clients at a server: `serve` itself on a thread, with the fake worker and a made city.

mod common;

use std::fs;
use std::io::Write;
use std::os::unix::net::{UnixListener, UnixStream};
use std::thread;
use std::time::{Duration, Instant};

use assay::{Home, Request, Version, read_frame};
use common::server::{Place, last, waiting};
use common::{Gate, PATIENCE, folder, is_alive, lines, wait_until};
use serde_json::json;

#[test]
fn a_client_that_leaves_frees_its_place_and_its_slot() {
    let place = Place::new(1);
    let marks = place.at("marks");
    place.write_shape("long", json!({ "mark": marks, "hold": place.at("gate") }));
    place.write_shape("short", json!({}));
    let servers = [place.server("a"), place.server("b")];
    // after the servers, so that a test that fails opens it before they end
    let gate = Gate(place.at("gate"));
    // the city is there from here on
    for server in &servers {
        assert_eq!(server.done("try short").0, 0);
    }

    let runs = servers[0].asked("try long");
    wait_until(|| lines(&marks).len() == 1);
    let [mut first, mut second] = [(); 2].map(|()| {
        let mut client = servers[1].asked("try short");
        let said = waiting(&mut client);
        assert_eq!(said.1, "this machine runs at most 1 job at once");
        (client, said.0)
    });
    assert_eq!((first.1, second.1), (0, 1));
    let status = servers[1].status();
    assert!(status.contains("0 running  2 waiting"), "{status}");

    // one that waits leaves, and the one behind it moves up
    drop(std::mem::replace(
        &mut first.0,
        UnixStream::pair().unwrap().0,
    ));
    wait_until(|| servers[1].status().contains("0 running  1 waiting"));

    // one whose job runs leaves: the job is done to its end, and the slot is free then
    drop(runs);
    let status = servers[0].status();
    assert!(status.contains("1 running  0 waiting"), "{status}");
    gate.open();
    let (code, out, _) = last(&mut second.0);
    assert_eq!((code, out.is_empty()), (0, false));
    wait_until(|| servers[0].status().contains("0 running  0 waiting"));
}

#[test]
fn everyone_waits_for_the_city_and_no_worker_starts_before() {
    let place = Place::new(2);
    place.write_shape("short", json!({}));
    let script = "echo made >> \"$0\"; while [ ! -e \"$0.go\" ]; do sleep 0.01; done; echo \"$0\"";
    let server = place.server_with("a", script);
    let gate = Gate(place.at("city.go"));
    let mut clients = [(); 5].map(|()| server.asked("try short"));
    for client in &mut clients {
        let (ahead, why) = waiting(client);
        let reading = "reading the city, once for these sources (about a minute)";
        assert_eq!((ahead, why.as_str()), (0, reading));
    }
    let status = server.status();
    assert!(
        status.contains("with 0 workers  0 running  0 waiting"),
        "{status}"
    );
    gate.open();
    for client in &mut clients {
        assert_eq!(last(client).0, 0);
    }
    assert_eq!(lines(&place.at("city")), ["made"]);
}

#[test]
fn a_city_that_fails_is_an_error_with_the_log() {
    let place = Place::new(1);
    place.write_shape("short", json!({}));
    let server = place.server_with("a", "echo 'no lots.parquet' >&2; exit 1");
    let (code, _, err) = server.done("try short");
    assert_eq!(code, 2);
    assert!(err.contains("no lots.parquet"), "{err}");
    assert!(err.contains("server.log"), "{err}");
}

#[test]
fn a_job_ends_as_its_worker_says() {
    let place = Place::new(2);
    let server = place.server("a");
    place.write_shape("refused", json!({ "refuse": "drawn twice" }));
    assert_eq!(
        server.done("try refused"),
        (1, String::new(), "drawn twice\n".into())
    );
    place.write_shape("dies", json!({ "exit": 3 }));
    let (code, _, err) = server.done("try dies");
    assert_eq!(code, 2);
    assert!(err.contains("ended during the mesh check"), "{err}");
    assert!(err.contains("server.log"), "{err}");
    let (code, _, err) = server.done("try none");
    assert_eq!(code, 2);
    assert!(err.contains("none has no shape file"), "{err}");
    // what had no answer counts too: the job is over
    let status = server.status();
    assert!(status.contains("0 running  0 waiting  3 done"), "{status}");
    server.done("try");
    assert!(server.status().contains("  3 done"), "no job was asked");
}

/// A server that gives its answer a byte at a time holds up `status` no longer than a silent one.
#[test]
fn status_does_not_wait_for_an_answer_that_trickles() {
    let folder = folder();
    let home = Home {
        root: folder.path().join("assayer"),
    };
    let version = Version("a".repeat(16));
    let dir = home.version_dir(&version);
    fs::create_dir_all(&dir).unwrap();
    let listener = UnixListener::bind(dir.join("socket")).unwrap();
    let started = Instant::now();
    let trickles = thread::spawn(move || {
        let (mut client, _) = listener.accept().unwrap();
        read_frame::<Request>(&mut client).unwrap();
        client.write_all(&[0, 0, 1, 0, 0, 0, 0, 0]).unwrap();
        while started.elapsed() < PATIENCE && client.write_all(b" ").is_ok() {
            thread::sleep(Duration::from_millis(20));
        }
    });
    let request = Request {
        version: version.0.clone(),
        worktree: "/".into(),
        cwd: "/".into(),
        words: vec!["status".into()],
        input: None,
        may_repeat: true,
    };
    assert_eq!(assay::status(&home, None, &request).unwrap(), 0);
    let took = started.elapsed();
    trickles.join().unwrap();
    assert!(took < PATIENCE / 2, "{took:?}");
}

#[test]
fn status_counts_the_workers_and_they_end_with_the_server() {
    let place = Place::new(2);
    let server = place.server("a");
    place.write_shape("grows", json!({ "growMb": 500 }));
    let megabytes = |status: &str| -> u64 {
        let words: Vec<&str> = status.split_whitespace().collect();
        let unit = words.iter().position(|word| *word == "MB").unwrap();
        words[unit - 1].parse().unwrap()
    };
    let before = server.status();
    assert!(before.contains("MB with 0 workers"), "{before}");
    let (_, worker, _) = server.done("try grows");
    let after = server.status();
    assert!(after.contains("MB with 1 worker "), "{after}");
    assert!(
        megabytes(&after) >= megabytes(&before) + 400,
        "{before}{after}"
    );
    assert!(after.contains("0 buildings' evidence, 0 MB"), "{after}");
    drop(server);
    assert!(!is_alive(worker.trim()));
}
