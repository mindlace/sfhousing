//! Jobs of clients at a server: `serve` itself on a thread, with the fake worker and a made city.

mod common;

use std::fs;
use std::io::Write;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use assay::{
    Home, Reply, Request, Result, ServerOptions, Version, WorkerLimits, read_frame, serve,
    write_frame,
};
use common::{Gate, PATIENCE, fake_worker, folder, is_alive, lines, wait_until};
use serde_json::{Value, json};
use tempfile::TempDir;

/// A cache with servers, and a worktree with shape files for the fake worker.
struct Place {
    folder: TempDir,
    jobs: usize,
}

impl Place {
    fn new(jobs: usize) -> Place {
        let folder = folder();
        fs::create_dir_all(folder.path().join("tree/pipeline/towers")).unwrap();
        Place { folder, jobs }
    }

    fn at(&self, path: &str) -> PathBuf {
        self.folder.path().join(path)
    }

    fn write_shape(&self, name: &str, does: Value) {
        let file = self.at(&format!("tree/pipeline/towers/{name}.json"));
        fs::write(file, does.to_string()).unwrap();
    }

    fn server(&self, version: &str) -> Server {
        self.server_with(version, "echo made >> \"$0\"; echo \"$0\"")
    }

    /// A server whose city is made by the script, which is given the path of a file for its marks.
    fn server_with(&self, version: &str, city: &str) -> Server {
        let home = Home {
            root: self.at("assayer"),
        };
        let version = Version(version.repeat(16));
        let dir = home.version_dir(&version);
        fs::create_dir_all(dir.join("code")).unwrap();
        let mut city: Vec<_> = ["/bin/sh", "-c", city].map(Into::into).into();
        city.push(self.at("city").into());
        let options = ServerOptions {
            home,
            version: version.clone(),
            idle: Duration::from_secs(600),
            client_wait: Duration::from_secs(30),
            say_after: Duration::ZERO,
            worker: fake_worker(),
            city,
            limits: WorkerLimits::default(),
            jobs: self.jobs,
        };
        let server = Server {
            socket: dir.join("socket"),
            version,
            worktree: self.at("tree"),
            serving: Some(thread::spawn(|| serve(options))),
        };
        wait_until(|| UnixStream::connect(&server.socket).is_ok());
        server
    }
}

struct Server {
    socket: PathBuf,
    version: Version,
    worktree: PathBuf,
    serving: Option<JoinHandle<Result<()>>>,
}

impl Server {
    fn asked(&self, words: &str) -> UnixStream {
        let mut client = UnixStream::connect(&self.socket).unwrap();
        client.set_read_timeout(Some(PATIENCE)).unwrap();
        let request = Request {
            version: self.version.0.clone(),
            worktree: self.worktree.clone(),
            cwd: self.worktree.clone(),
            words: words.split(' ').map(str::to_owned).collect(),
            may_repeat: false,
        };
        write_frame(&mut client, &request, &[]).unwrap();
        client
    }

    fn done(&self, words: &str) -> (i32, String, String) {
        last(&mut self.asked(words))
    }

    fn status(&self) -> String {
        self.done("status").1
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let stop = self.asked("stop");
        let ended = self.serving.take().unwrap().join();
        // it lets go of whoever asked for the end only then
        drop(stop);
        if !thread::panicking() {
            ended.unwrap().unwrap();
        }
    }
}

fn next(client: &mut UnixStream) -> Reply {
    read_frame(client).unwrap().expect("a reply").0
}

/// The end of the answer, whatever is said before.
fn last(client: &mut UnixStream) -> (i32, String, String) {
    loop {
        if let Reply::Done { code, out, err } = next(client) {
            return (code, out, err);
        }
    }
}

/// What a client is told of its wait.
fn waiting(client: &mut UnixStream) -> (usize, String) {
    match next(client) {
        Reply::Waiting { ahead, why, .. } => (ahead, why),
        done => panic!("{done:?}"),
    }
}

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
        assert_eq!(server.done("check short").0, 0);
    }

    let runs = servers[0].asked("check long");
    wait_until(|| lines(&marks).len() == 1);
    let [mut first, mut second] = [(); 2].map(|()| {
        let mut client = servers[1].asked("check short");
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
    let mut clients = [(); 5].map(|()| server.asked("check short"));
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
    let (code, _, err) = server.done("check short");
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
        server.done("check refused"),
        (1, String::new(), "drawn twice\n".into())
    );
    place.write_shape("dies", json!({ "exit": 3 }));
    let (code, _, err) = server.done("check dies");
    assert_eq!(code, 2);
    assert!(err.contains("ended during the mesh check"), "{err}");
    assert!(err.contains("server.log"), "{err}");
    let (code, _, err) = server.done("check none");
    assert_eq!(code, 2);
    assert!(err.contains("pipeline/towers/none.json"), "{err}");
    let status = server.status();
    assert!(status.contains("0 running  0 waiting"), "{status}");
}

#[test]
fn a_shape_file_is_named_and_not_pointed_at() {
    let place = Place::new(1);
    let server = place.server("a");
    let text = json!({}).to_string();
    fs::write(place.at("tree/x.json"), &text).unwrap();
    place.write_shape(".hidden", json!({}));
    for name in [
        "",
        "../../x",
        place.at("tree/x").to_str().unwrap(),
        ".hidden",
        "a/../b",
    ] {
        let (code, _, err) = server.done(&format!("check {name}"));
        assert_eq!(code, 2, "{name}");
        assert!(err.contains("is no shape file's name"), "{name}: {err}");
    }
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
    let (_, worker, _) = server.done("check grows");
    let after = server.status();
    assert!(after.contains("MB with 1 worker "), "{after}");
    assert!(
        megabytes(&after) >= megabytes(&before) + 400,
        "{before}{after}"
    );
    assert!(after.contains("0 buildings' points, 0 MB"), "{after}");
    drop(server);
    assert!(!is_alive(worker.trim()));
}
