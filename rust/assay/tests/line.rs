//! Who runs and who waits, for several servers on one machine: here several lines on one folder.

mod common;

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use assay::{Line, Reply, Slots, weight_of};
use common::{folder, wait_until};
use rustix::process::{Resource, getrlimit, setrlimit};

const NOT_SAID: Duration = Duration::from_secs(600);

fn line(folder: &tempfile::TempDir, slots: usize) -> Line {
    Line::new(
        Slots::open(&folder.path().join("slots"), slots).unwrap(),
        NOT_SAID,
    )
}

fn stays() -> bool {
    false
}

#[test]
fn never_more_than_the_slots_across_two_servers() {
    const SLOTS: usize = 4;
    let folder = folder();
    let servers = [line(&folder, SLOTS), line(&folder, SLOTS)];
    let taken = AtomicUsize::new(0);
    let most = AtomicUsize::new(0);
    let done = AtomicUsize::new(0);
    thread::scope(|scope| {
        for job in 0..60 {
            let (server, taken, most, done) = (&servers[job % 2], &taken, &most, &done);
            // both servers want one, some and all of the slots, so each often holds a part
            let weight = [1, 3, 1, 4, 2, 1][job / 2 % 6];
            let first = if job % 3 == 0 { SLOTS } else { 1 };
            scope.spawn(move || {
                let works = |weight| {
                    let now = taken.fetch_add(weight, Ordering::SeqCst) + weight;
                    most.fetch_max(now, Ordering::SeqCst);
                    thread::yield_now();
                    taken.fetch_sub(weight, Ordering::SeqCst);
                };
                let mut turn = server.wait(weight.min(first), &stays, &mut |_| {}).unwrap();
                works(weight.min(first));
                if weight > first {
                    // in two parts, the first with one slot
                    turn = server.again(turn, weight, &stays, &mut |_| {}).unwrap();
                    works(weight);
                }
                drop(turn);
                done.fetch_add(1, Ordering::SeqCst);
            });
        }
    });
    assert_eq!(done.into_inner(), 60);
    assert!(most.load(Ordering::SeqCst) <= SLOTS, "{most:?} at once");
    for server in &servers {
        let counts = server.counts();
        assert_eq!((counts.running, counts.waiting), (0, 0));
    }
}

#[test]
fn as_many_run_as_there_are_slots() {
    let folder = folder();
    let servers = [line(&folder, 3), line(&folder, 3)];
    let turns: Vec<_> = [0, 1, 0]
        .map(|server| servers[server].wait(1, &stays, &mut |_| {}).unwrap())
        .into();
    assert_eq!(servers[0].counts().running, 2);
    assert_eq!(servers[1].counts().running, 1);
    let gone = AtomicBool::new(false);
    thread::scope(|scope| {
        // let go when an assertion fails, which would otherwise wait for the fourth
        let _turns = turns;
        let fourth = scope.spawn(|| {
            let gone = || gone.load(Ordering::SeqCst);
            servers[1].wait(1, &gone, &mut |_| {}).is_some()
        });
        wait_until(|| servers[1].counts().waiting == 1);
        gone.store(true, Ordering::SeqCst);
        assert!(!fourth.join().unwrap(), "there was no fourth slot");
    });
}

/// Not a test: a server that holds a slot until it is killed or its input ends.
#[test]
#[ignore = "a program that another test starts"]
fn holder() {
    let Some(folder) = std::env::var_os("HOLDER_SLOTS") else {
        return;
    };
    let line = Line::new(Slots::open(folder.as_ref(), 2).unwrap(), NOT_SAID);
    let _turn = line.wait(2, &stays, &mut |_| {}).unwrap();
    println!("\nholds");
    std::io::stdout().flush().unwrap();
    let _ = std::io::stdin().read_line(&mut String::new());
}

/// Ends with the test, whatever becomes of it.
struct Ended(Child);

impl Drop for Ended {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn a_killed_holder_frees_its_slot() {
    let folder = folder();
    let line = line(&folder, 2);
    let mut started = Ended(
        Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "holder", "--ignored", "--nocapture"])
            .env("HOLDER_SLOTS", folder.path().join("slots"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let said = BufReader::new(started.0.stdout.take().unwrap());
    assert!(said.lines().any(|line| line.unwrap() == "holds"));
    let has_turn = AtomicBool::new(false);
    thread::scope(|scope| {
        // ends when an assertion fails, which would otherwise wait for the job
        let mut holder = started;
        scope.spawn(|| {
            let turn = line.wait(1, &stays, &mut |_| {});
            has_turn.store(turn.is_some(), Ordering::SeqCst);
        });
        wait_until(|| line.counts().waiting == 1);
        assert!(!has_turn.load(Ordering::SeqCst));
        holder.0.kill().unwrap();
        wait_until(|| has_turn.load(Ordering::SeqCst));
    });
}

/// Not a test: two servers whose files may not grow any more, their log's neither, from the moment
/// when the first has told of a job that waits. Prints which of the jobs after it had their turn.
#[test]
#[ignore = "a program that another test starts"]
fn on_a_full_disk() {
    let Some(folder) = std::env::var_os("FULL_DISK_SLOTS") else {
        return;
    };
    let [first, second] =
        [(); 2].map(|()| Line::new(Slots::open(folder.as_ref(), 1).unwrap(), NOT_SAID));
    // on a thread of its own, as a job is, so that a panic is its own as well
    let has_turn = |line: &Line| {
        let since = Instant::now();
        let gone = || since.elapsed() > Duration::from_secs(5);
        let job = || line.wait(1, &gone, &mut |_| {}).is_some();
        thread::scope(|scope| scope.spawn(job).join().unwrap_or(false))
    };
    let held = second.wait(1, &stays, &mut |_| {});
    let waited = thread::scope(|scope| {
        let job = scope.spawn(|| has_turn(&first));
        wait_until(|| first.counts().waiting == 1);
        let mut limit = getrlimit(Resource::Fsize);
        limit.current = Some(0);
        setrlimit(Resource::Fsize, limit).unwrap();
        drop(held);
        job.join().unwrap()
    });
    let turns = [&second, &first, &first, &second].map(has_turn);
    let counts = [first.counts(), second.counts()].map(|counts| (counts.running, counts.waiting));
    println!("\n{waited} {turns:?} {counts:?}");
}

#[test]
fn a_full_disk_stops_no_line() {
    let folder = folder();
    // a file that would grow past the limit ends its program, unless that is ignored
    let script = "trap '' XFSZ; exec \"$0\" --exact on_a_full_disk --ignored --nocapture";
    let run = Command::new("/bin/sh")
        .args(["-c", script])
        .arg(std::env::current_exe().unwrap())
        .env("FULL_DISK_SLOTS", folder.path().join("slots"))
        .stderr(std::fs::File::create(folder.path().join("log")).unwrap())
        .output()
        .unwrap();
    let said = String::from_utf8(run.stdout).unwrap();
    let all = "true [true, true, true, true] [(0, 0), (0, 0)]";
    assert!(said.contains(all), "{said}");
}

/// Fills the slots, lets the jobs come one after another, each with its server and weight, frees the
/// slots and gives the order the jobs ran in.
fn order_of(slots: usize, jobs: &[(usize, usize)]) -> Vec<usize> {
    let folder = folder();
    let servers = [line(&folder, slots), line(&folder, slots)];
    let ran = Mutex::new(Vec::new());
    thread::scope(|scope| {
        let all = servers[0].wait(slots, &stays, &mut |_| {}).unwrap();
        for (job, (server, weight)) in jobs.iter().enumerate() {
            let (server, ran) = (&servers[*server], &ran);
            scope.spawn(move || {
                let _turn = server.wait(*weight, &stays, &mut |_| {}).unwrap();
                ran.lock().unwrap().push(job);
            });
            wait_until(|| {
                servers
                    .iter()
                    .map(|one| one.counts().waiting)
                    .sum::<usize>()
                    == job + 1
            });
        }
        drop(all);
    });
    ran.into_inner().unwrap()
}

#[test]
fn first_come_first_served() {
    assert_eq!(order_of(1, &[(0, 1); 8]), Vec::from_iter(0..8));
}

#[test]
fn first_come_first_served_across_two_servers() {
    // The first server has most of the jobs, and would have all its turns first if the one that
    // frees a slot could take it again at once.
    let jobs = [0, 0, 1, 0, 0, 1, 1, 0].map(|server| (server, 1));
    assert_eq!(order_of(1, &jobs), Vec::from_iter(0..8));
}

#[test]
fn a_job_that_needs_many_slots_is_not_passed_by_small_ones() {
    // each of the heavy ones needs all four, so nothing can run beside them
    let jobs = [(0, 4), (1, 4), (0, 4), (1, 4)];
    assert_eq!(order_of(4, &jobs), [0, 1, 2, 3]);

    let folder = folder();
    let servers = [line(&folder, 2), line(&folder, 2)];
    let ran = Mutex::new(Vec::new());
    thread::scope(|scope| {
        let one = servers[0].wait(1, &stays, &mut |_| {}).unwrap();
        for (server, weight, name) in [(0, 2, "heavy"), (1, 1, "small")] {
            let (server, ran) = (&servers[server], &ran);
            scope.spawn(move || {
                let _turn = server.wait(weight, &stays, &mut |_| {}).unwrap();
                ran.lock().unwrap().push(name);
            });
            // a slot is free, and the small one could run in it
            wait_until(|| server.counts().waiting == 1);
        }
        drop(one);
    });
    assert_eq!(ran.into_inner().unwrap(), ["heavy", "small"]);
}

#[test]
fn a_client_that_leaves_gives_up_its_place() {
    let folder = folder();
    let servers = [line(&folder, 2), line(&folder, 2)];
    let gone = [const { AtomicBool::new(false) }; 2];
    thread::scope(|scope| {
        let one = servers[0].wait(1, &stays, &mut |_| {}).unwrap();
        // the first holds the free slot, and waits for the other
        let left = [2, 1].map(|weight| {
            let (server, gone) = (&servers[0], &gone[2 - weight]);
            let left = scope.spawn(move || {
                let gone = || gone.load(Ordering::SeqCst);
                server.wait(weight, &gone, &mut |_| {}).is_none()
            });
            let before = 2 - weight;
            wait_until(|| server.counts().waiting == before + 1);
            left
        });
        // the one behind leaves first, and then the one that holds a part
        gone[1].store(true, Ordering::SeqCst);
        wait_until(|| servers[0].counts().waiting == 1);
        gone[0].store(true, Ordering::SeqCst);
        assert!(
            left.map(|left| left.join().unwrap())
                .iter()
                .all(|left| *left)
        );
        assert_eq!(servers[0].counts().waiting, 0);
        // the slot it held is free for the other server
        drop(servers[1].wait(1, &stays, &mut |_| {}).unwrap());
        drop(one);
    });
}

#[test]
fn a_client_is_told_after_five_seconds() {
    let folder = folder();
    let slots = || Slots::open(&folder.path().join("slots"), 1).unwrap();
    let line = Line::new(slots(), Duration::ZERO);
    let said = Mutex::new(Vec::new());
    let say = |reply| said.lock().unwrap().push(reply);
    let first = line.wait(1, &stays, &mut { say }).unwrap();
    assert_eq!(*said.lock().unwrap(), [], "it did not wait");
    thread::scope(|scope| {
        for job in 1..=2 {
            scope.spawn(|| line.wait(1, &stays, &mut { say }).unwrap());
            wait_until(|| said.lock().unwrap().len() == job);
        }
        drop(first);
    });
    // each once
    let told: Vec<_> = said.into_inner().unwrap();
    let waiting = |ahead| Reply::Waiting {
        seconds: 0,
        ahead,
        why: "this machine runs at most 1 job at once".into(),
    };
    assert_eq!(told, [waiting(0), waiting(1)]);
}

#[test]
fn a_large_building_takes_more_slots() {
    assert_eq!(
        [0, 1, 1_500_000, 1_500_001, 5_500_000].map(weight_of),
        [1, 1, 1, 2, 4]
    );
    // and never more than there are
    let folder = folder();
    let line = line(&folder, 2);
    drop(
        line.wait(weight_of(50_000_000), &stays, &mut |_| {})
            .unwrap(),
    );
}

/// Where the parts of a job go, that gives its slots back and needs others: a first part of one slot
/// in the first server, and one of all. `jobs` came after it, and wait for the slot that is left.
fn order_with_two_parts(slots: usize, jobs: &[(usize, usize)]) -> Vec<&'static str> {
    const NAMES: [&str; 3] = ["one", "two", "three"];
    let folder = folder();
    let servers = [line(&folder, slots), line(&folder, slots)];
    let ran = Mutex::new(Vec::new());
    let waiting = || {
        servers
            .iter()
            .map(|one| one.counts().waiting)
            .sum::<usize>()
    };
    thread::scope(|scope| {
        let first = servers[0].wait(1, &stays, &mut |_| {}).unwrap();
        let rest = servers[1].wait(slots - 1, &stays, &mut |_| {}).unwrap();
        for (job, (server, weight)) in jobs.iter().enumerate() {
            let (server, ran) = (&servers[*server], &ran);
            scope.spawn(move || {
                let _turn = server.wait(*weight, &stays, &mut |_| {}).unwrap();
                ran.lock().unwrap().push(NAMES[job]);
            });
            wait_until(|| waiting() == job + 1);
        }
        let second = scope.spawn(|| {
            let _turn = servers[0].again(first, slots, &stays, &mut |_| {}).unwrap();
            ran.lock().unwrap().push("the second part");
        });
        wait_until(|| waiting() == jobs.len() + 1);
        drop(rest);
        second.join().unwrap();
    });
    ran.into_inner().unwrap()
}

#[test]
fn a_second_part_keeps_the_place_of_the_job() {
    // each needs all the slots, so none runs beside another
    let order = order_with_two_parts(3, &[(0, 3), (0, 3)]);
    assert_eq!(order, ["the second part", "one", "two"]);
}

#[test]
fn a_second_part_does_not_wait_for_one_that_gathers_for_it() {
    // in another server, one that gathers already has its turn, and those behind it wait
    let order = order_with_two_parts(3, &[(1, 3), (0, 3), (1, 3)]);
    assert_eq!(order[2..], ["two", "three"]);
    assert_eq!(order.len(), 4);
}

#[test]
fn a_client_that_leaves_between_two_parts_frees_both() {
    let folder = folder();
    let line = line(&folder, 2);
    let turn = line.wait(1, &stays, &mut |_| {}).unwrap();
    assert!(line.again(turn, 2, &|| true, &mut |_| {}).is_none());
    let counts = line.counts();
    assert_eq!((counts.running, counts.waiting), (0, 0));
    drop(line.wait(2, &stays, &mut |_| {}).unwrap());
}
