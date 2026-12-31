//! The Node workers with a fake one in place of the mesh work, and the city that is made for them.

mod common;

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::thread;
use std::time::Duration;

use assay::{Ask, City, Reply, WorkerError, WorkerLimits, Workers};
use common::{Gate, PATIENCE, check, fake_worker, folder, is_alive, lines, wait_until};
use serde::Deserialize;
use serde_json::json;

#[derive(Debug, Deserialize)]
struct Checked {
    lines: Vec<String>,
}

fn limits() -> WorkerLimits {
    WorkerLimits {
        look_every: Duration::from_millis(50),
        ..WorkerLimits::default()
    }
}

fn workers(limits: WorkerLimits) -> Workers {
    Workers::new(fake_worker(), "/".into(), limits)
}

/// The id of the worker that answered.
fn answered(workers: &Workers, does: serde_json::Value) -> String {
    let (checked, data) = workers.ask::<Checked>(&check(does)).unwrap();
    assert_eq!(data, [1, 2, 3]);
    checked.lines[0].clone()
}

#[test]
fn the_limits_are_the_specs() {
    let limits = WorkerLimits::default();
    assert_eq!(limits.workers, 3);
    assert_eq!(limits.processor_time, Duration::from_secs(60));
    assert_eq!(limits.time, Duration::from_secs(180));
    assert_eq!(
        (limits.bytes, limits.soft_bytes),
        (1_000_000_000, 900_000_000)
    );
}

#[test]
fn a_worker_answers_one_ask_after_another() {
    let workers = workers(limits());
    assert!(workers.pids().is_empty());
    let first = answered(&workers, json!({}));
    assert_eq!(answered(&workers, json!({})), first);
    assert_eq!(workers.pids(), [first.parse::<u32>().unwrap()]);
    let refused = workers.ask::<Checked>(&check(json!({ "refuse": "no such lot" })));
    let Err(WorkerError::Refused { message, code }) = refused else {
        panic!("{refused:?}")
    };
    assert_eq!((message.as_str(), code), ("no such lot", 1));
    assert_eq!(
        answered(&workers, json!({})),
        first,
        "a refusal harms nobody"
    );
    drop(workers);
    assert!(!is_alive(&first), "it ends with its server");
}

#[test]
fn there_are_never_more_workers_than_allowed() {
    let folder = folder();
    let (gate, marks) = (folder.path().join("gate"), folder.path().join("marks"));
    let workers = workers(limits());
    thread::scope(|scope| {
        let opens = Gate(gate.clone());
        for _ in 0..8 {
            scope.spawn(|| answered(&workers, json!({ "mark": marks, "hold": gate })));
        }
        wait_until(|| lines(&marks).len() == 3);
        opens.open();
    });
    let mut pids = lines(&marks);
    assert_eq!(pids.len(), 8);
    pids.sort();
    pids.dedup();
    assert_eq!(pids.len(), 3);
}

/// Two workers work on while a third is stopped for the reason given; it is replaced after that.
fn only_one_is_stopped(limits: WorkerLimits, does: serde_json::Value, why: &str) -> WorkerError {
    let folder = folder();
    let (gate, marks) = (folder.path().join("gate"), folder.path().join("marks"));
    let workers = workers(limits);
    let stopped = thread::scope(|scope| {
        let opens = Gate(gate.clone());
        let others = [(); 2]
            .map(|()| scope.spawn(|| answered(&workers, json!({ "mark": marks, "hold": gate }))));
        wait_until(|| lines(&marks).len() == 2);
        let mut does = does;
        does["mark"] = json!(marks);
        let stopped = workers.ask::<Checked>(&check(does)).unwrap_err();
        let pid = lines(&marks).pop().unwrap();
        assert!(!is_alive(&pid));
        // while the others still work, the next job has a new worker in its place
        let next = answered(&workers, json!({}));
        assert!(!lines(&marks).contains(&next));
        opens.open();
        for other in others {
            other.join().unwrap();
        }
        stopped
    });
    assert_eq!(stopped.to_string(), why);
    stopped
}

#[test]
fn a_slow_worker_is_replaced_and_only_its_job_fails() {
    let limits = WorkerLimits {
        processor_time: Duration::from_secs(1),
        ..limits()
    };
    let why = "the mesh check took over 1 s of processor time and was stopped";
    let error = only_one_is_stopped(limits, json!({ "spin": true }), why);
    assert!(matches!(error, WorkerError::TooLong { .. }));
}

#[test]
fn a_worker_that_waits_for_ever_is_stopped_by_the_clock() {
    let folder = folder();
    let limits = WorkerLimits {
        time: Duration::from_secs(1),
        ..limits()
    };
    let workers = workers(limits);
    let never = folder.path().join("never");
    let error = workers
        .ask::<Checked>(&check(json!({ "hold": never })))
        .unwrap_err();
    let why = "the mesh check took over 1 s and was stopped";
    assert_eq!(error.to_string(), why);
}

#[test]
fn a_large_worker_is_replaced_and_only_its_job_fails() {
    let limits = WorkerLimits {
        bytes: 300_000_000,
        ..limits()
    };
    let does = json!({ "growMb": 400, "hold": "/none/such" });
    let why = "the mesh check passed 300 MB and was stopped";
    let error = only_one_is_stopped(limits, does, why);
    assert!(matches!(error, WorkerError::TooLarge { .. }));
}

#[test]
fn a_worker_above_the_soft_limit_is_replaced_between_jobs() {
    let workers = workers(WorkerLimits {
        soft_bytes: 300_000_000,
        ..limits()
    });
    let first = answered(&workers, json!({}));
    assert_eq!(answered(&workers, json!({ "growMb": 400 })), first);
    assert!(!is_alive(&first));
    assert!(workers.pids().is_empty());
    assert_ne!(answered(&workers, json!({})), first);
}

#[test]
fn an_ask_that_needs_room_gets_a_fresh_worker_when_the_last_is_large() {
    let stale = Ask::ScoreStale {
        towers_dir: "/none".into(),
        names: vec!["L1_none.json".into()],
    };
    // any worker is over the one and none over the other
    for (roomy_bytes, is_same) in [(1, false), (900_000_000, true)] {
        let workers = workers(WorkerLimits {
            roomy_bytes,
            ..limits()
        });
        let first = answered(&workers, json!({}));
        assert_eq!(answered(&workers, json!({})), first, "others take it");
        workers.ask::<serde_json::Value>(&stale).unwrap();
        assert_eq!(is_alive(&first), is_same);
        assert_eq!(workers.pids().len(), 1);
    }
}

#[test]
fn a_worker_that_dies_fails_its_job_alone() {
    let workers = workers(limits());
    let died = workers
        .ask::<Checked>(&check(json!({ "exit": 3 })))
        .unwrap_err();
    assert_eq!(
        died.to_string(),
        "the worker ended during the mesh check (exit status: 3)"
    );
    // one that was killed while it had nothing to do is seen before it is given a job
    let idle = answered(&workers, json!({}));
    kill(&idle);
    wait_until(|| !is_alive(&idle));
    assert_ne!(answered(&workers, json!({})), idle);
}

fn kill(pid: &str) {
    let killed = std::process::Command::new("kill")
        .args(["-KILL", pid])
        .status();
    assert!(killed.unwrap().success());
}

#[test]
fn a_worker_whose_answer_cannot_be_read_is_ended_though_it_lives() {
    let unreadable = "the worker's answer to the mesh check cannot be read";
    let folder = folder();
    let marks = folder.path().join("marks");
    let workers = workers(limits());
    for (garble, why) in [
        ("json", unreadable),
        ("cut", unreadable),
        ("id", "it answered another ask"),
        ("closed", "the worker ended during the mesh check"),
    ] {
        let does = json!({ "mark": marks, "garble": garble });
        let (tell, told) = channel();
        let given = thread::scope(|scope| {
            scope.spawn(|| tell.send(workers.ask::<Checked>(&check(does))));
            let given = told.recv_timeout(PATIENCE);
            if given.is_err() {
                // the ask would wait for ever
                kill(lines(&marks).last().unwrap());
            }
            given
        });
        let error = given.expect(garble).unwrap_err().to_string();
        assert!(error.contains(why), "{garble}: {error}");
        assert!(!is_alive(lines(&marks).last().unwrap()), "{garble}");
        // there is room for the next one
        assert!(workers.pids().is_empty(), "{garble}");
        answered(&workers, json!({}));
    }
}

/// Not a test: two asks that wait for ever, where there is no `ps`.
#[test]
#[ignore = "a program that another test starts"]
fn without_ps() {
    let Ok(words) = std::env::var("WORKER_WORDS") else {
        return;
    };
    let limits = WorkerLimits {
        time: Duration::from_millis(500),
        ..limits()
    };
    let workers = Workers::new(words.lines().map(Into::into).collect(), "/".into(), limits);
    for _ in 0..2 {
        let waits = check(json!({ "hold": "/none/such" }));
        println!("\n{}", workers.ask::<Checked>(&waits).unwrap_err());
    }
}

#[test]
fn without_ps_the_clock_still_limits_and_the_log_says_so_once() {
    let words: Vec<_> = fake_worker()
        .into_iter()
        .map(|word| word.into_string().unwrap())
        .collect();
    let run = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "without_ps", "--ignored", "--nocapture"])
        .env("WORKER_WORDS", words.join("\n"))
        .env("PATH", "/none")
        .output()
        .unwrap();
    let count = |text: Vec<u8>, what: &str| String::from_utf8(text).unwrap().matches(what).count();
    assert_eq!(count(run.stdout, "took over 0.5 s and was stopped"), 2);
    assert_eq!(count(run.stderr, "`ps` does not tell"), 1);
}

#[test]
fn an_ask_that_meets_a_worker_ending_after_a_trap_goes_to_another() {
    let workers = workers(limits());
    let trapped = workers
        .ask::<Checked>(&check(json!({ "trap": true })))
        .unwrap_err();
    assert!(trapped.to_string().contains("mesh library"), "{trapped}");
    let [first] = workers.pids()[..] else {
        panic!()
    };
    assert_ne!(answered(&workers, json!({})), first.to_string());
}

#[test]
fn a_worker_that_cannot_start_is_an_error() {
    let workers = Workers::new(vec!["/none/such".into()], "/".into(), limits());
    // more than there may be: one that did not start leaves its place
    for _ in 0..4 {
        let died = workers.ask::<Checked>(&check(json!({}))).unwrap_err();
        assert!(died.to_string().contains("/none/such"), "{died}");
    }
}

/// A command that notes that it runs, waits for the gate and then makes the city, or fails.
fn city_command(folder: &tempfile::TempDir) -> (Vec<std::ffi::OsString>, PathBuf) {
    let script = "echo made >> marks; echo 'reading the city' >&2; \
        while [ ! -e gate ]; do sleep 0.01; done; \
        if [ -e broken ]; then echo 'no source' >&2; exit 1; fi; \
        touch city.duckdb; echo \"$PWD/city.duckdb\"";
    let command = ["/bin/sh", "-c", script].map(Into::into).into();
    (command, folder.path().join("marks"))
}

#[test]
fn the_city_is_made_once_and_everyone_waits() {
    let folder = folder();
    let (command, marks) = city_command(&folder);
    let city = City::new(command, folder.path().to_owned(), Duration::ZERO, PATIENCE);
    let said = Mutex::new(Vec::new());
    let say = |reply| said.lock().unwrap().push(reply);
    let left = AtomicBool::new(false);
    let gone = || left.load(Ordering::SeqCst);
    thread::scope(|scope| {
        let gate = Gate(folder.path().join("gate"));
        // the one that started it leaves, and it is made all the same
        let leaves = scope.spawn(|| city.wait(&gone, &mut { say }).is_none());
        wait_until(|| said.lock().unwrap().len() == 1);
        let stay = [(); 7].map(|()| scope.spawn(|| city.wait(&|| false, &mut { say })));
        wait_until(|| said.lock().unwrap().len() == 8);
        left.store(true, Ordering::SeqCst);
        assert!(leaves.join().unwrap());
        gate.open();
        for waited in stay {
            waited.join().unwrap().unwrap().unwrap();
        }
    });
    assert_eq!(lines(&marks).len(), 1);
    let told = said.into_inner().unwrap();
    assert!(told.iter().all(|reply| *reply
        == Reply::Waiting {
            seconds: 0,
            ahead: 0,
            why: "reading the city, once for these sources (about a minute)".into(),
        }));
    // nothing is said or run once it is there
    city.wait(&|| false, &mut |_| panic!("it does not wait"))
        .unwrap()
        .unwrap();
    assert_eq!(lines(&marks).len(), 1);
    // it is made again when its file was taken away
    fs::remove_file(folder.path().join("city.duckdb")).unwrap();
    city.wait(&|| false, &mut |_| {}).unwrap().unwrap();
    assert_eq!(lines(&marks).len(), 2);
}

#[test]
fn a_city_that_fails_is_told_and_tried_again() {
    let folder = folder();
    let gate = Gate(folder.path().join("gate"));
    let (command, marks) = city_command(&folder);
    let city = City::new(command, folder.path().to_owned(), PATIENCE, PATIENCE);
    fs::write(folder.path().join("broken"), "").unwrap();
    gate.open();
    let error = city.wait(&|| false, &mut |_| {}).unwrap().unwrap_err();
    assert!(error.to_string().contains("no source"), "{error}");
    fs::remove_file(folder.path().join("broken")).unwrap();
    city.wait(&|| false, &mut |_| {}).unwrap().unwrap();
    assert_eq!(lines(&marks).len(), 2);
}

#[test]
fn a_city_that_does_not_end_is_stopped_and_says_what_it_waited_for() {
    let folder = folder();
    let script = "echo $$ >> marks; echo 'waiting for city.duckdb.lock' >&2; exec sleep 600";
    let city = City::new(
        ["/bin/sh", "-c", script].map(Into::into).into(),
        folder.path().to_owned(),
        PATIENCE,
        Duration::from_secs(1),
    );
    let error = city.wait(&|| false, &mut |_| {}).unwrap().unwrap_err();
    assert_eq!(
        error.to_string(),
        "the city could not be read: waiting for city.duckdb.lock (it took over 1 s and was stopped)"
    );
    let [pid] = &lines(&folder.path().join("marks"))[..] else {
        panic!("one process")
    };
    assert!(!is_alive(pid));
}
