use std::env;
use std::fmt::Display;
use std::fs::{self, DirBuilder, File, Permissions, TryLockError};
use std::io::{self, BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::thread;
use std::time::{Duration, SystemTime};

use rustix::io::Errno;
use rustix::process::{Pid, test_kill_process};

use crate::commands::words::{Review, Score};
use crate::jev::Service;
use crate::review::{self, Asking};
use crate::server::SAYS_READY;
use crate::shape_file;
use crate::until::Until;
use crate::{
    Error, Home, Reply, Request, Result, Version, find_node, program_key, read_frame, version_of,
    write_frame,
};

/// A wait longer than this is said.
const SAY_AFTER: Duration = Duration::from_secs(5);
/// The same for the first word of a server, which itself tells of a wait after `SAY_AFTER`: this is
/// for one that hangs or works for long.
const SAY_SILENT_AFTER: Duration = Duration::from_secs(7);
/// A version nobody has called for this long is cleared, with its program and what was left of its
/// making.
const KEEP_VERSIONS: Duration = Duration::from_secs(14 * 24 * 60 * 60);
/// `status` does not wait longer for a server that hangs.
const STATUS_WAIT: Duration = Duration::from_secs(2);
/// The image model's key, which a review is run with. No program that is started here gets it.
pub const KEY_NAME: &str = "TYPESAFE_API_KEY";
const CHANGED: &str = "the tools changed while they were copied: run it again";
/// What a server is given of its first client's environment. The rest stays with the client: a
/// server answers for every client, and some of them hold keys.
const KEPT_ENV: [&str; 7] = [
    "HOME",
    "LANG",
    "LOGNAME",
    "PATH",
    "SFH_ASSAY_JOBS",
    "TMPDIR",
    "USER",
];

/// Asks the version's server, starting it when there is none, prints what it answers and gives the
/// exit code. When the server ends before it has answered, it is started once more for a request
/// that may be sent again; another is an error, since its work may be done or half done.
pub fn ask(home: &Home, version: &Version, request: &Request) -> Result<i32> {
    Ok(asked(home, version, request)?.print())
}

/// Scores several buildings, each a request and a job of its own, so that others get their turns in
/// between. Which of them are out of date is asked once, of all. One that fails is named and the rest
/// go on; the exit code is then 1.
pub fn score_each(home: &Home, version: &Version, request: &Request, score: &Score) -> Result<i32> {
    let files = shape_file::all(&request.worktree)?;
    let is_one = score.buildings.len() == 1;
    let mut is_all_asked = true;
    let held: Vec<String> = if score.stale {
        let words = [
            &["score".to_owned()],
            &score.buildings[..],
            &["--why".to_owned()],
        ];
        let request = Request {
            words: words.concat(),
            ..request.clone()
        };
        let done = asked(home, version, &request)?;
        // a line a file, its name first
        let named = done.out.lines().filter_map(|line| line.split_once(": "));
        let held = named.filter_map(|(name, _)| shape_file::bid_of(name));
        let held = held.map(str::to_owned).collect();
        let code = done.print();
        // 1 is that some cannot be asked about, which are told
        if code > 1 || (is_one && code != 0) {
            return Ok(code);
        }
        is_all_asked = code == 0;
        held
    } else if score.buildings.is_empty() {
        files.iter().map(|(_, bid)| bid.clone()).collect()
    } else {
        score.buildings.clone()
    };
    let mut errors = 0;
    let mut failed = 0;
    // none when it failed, which is said; two servers in a row that end are no building's fault
    let mut one = |building: &String| -> Result<Option<Done>> {
        let mut words = vec!["score".to_owned(), building.clone(), "--short".to_owned()];
        words.extend(score.dry_run.then(|| "--dry-run".to_owned()));
        let request = Request {
            words,
            ..request.clone()
        };
        let why = match asked(home, version, &request) {
            Ok(done) if done.code == 0 => {
                errors = 0;
                return Ok(Some(done));
            }
            Ok(done) if is_one => return Ok(Some(done)),
            Ok(done) => {
                errors = 0;
                done.err
            }
            Err(why) if errors > 0 || is_one => return Err(why),
            Err(why) => {
                errors += 1;
                why.to_string()
            }
        };
        failed += 1;
        let name = files.iter().find(|(_, bid)| bid == building);
        let name = name.map_or(building, |(name, _)| name);
        print(io::stderr(), &shape_file::told_of(name, &why));
        Ok(None)
    };

    print(io::stdout(), &format!("{} to score\n", held.len()));
    for building in &held {
        if let Some(done) = one(building)? {
            let code = done.print();
            if code != 0 {
                return Ok(code);
            }
        }
    }
    Ok(i32::from(failed > 0 || !is_all_asked))
}

/// Makes a packet of each building, one after the other, so that others get their turns in between:
/// the server draws it, and its text is written here. One that fails is named and the rest go on;
/// the exit code is then 1, or of a single building its own. It is asked here, too, what stands
/// where the points are the higher: the server never has the key. A packet with places that could not
/// be asked about is whole, and the exit code is 2.
pub fn review_each(
    home: &Home,
    version: &Version,
    request: &Request,
    review: &Review,
    work: Option<&Path>,
    service: &Service,
) -> Result<i32> {
    let is_one = review.buildings.len() == 1;
    let work = work.map(|folder| folder.to_string_lossy().into_owned());
    let mut errors = 0;
    let mut failed = 0;
    let mut unasked: Vec<String> = Vec::new();
    let mut is_unanswered = false;
    let mut options = Vec::new();
    for (flag, value) in [("--as", &review.name), ("--work", &work)] {
        let value = value.iter();
        options.extend(value.flat_map(|value| [flag.to_owned(), value.clone()]));
    }
    for building in &review.buildings {
        let words = ["review".to_owned(), building.clone()].into_iter();
        let request = Request {
            words: words.chain(options.clone()).collect(),
            ..request.clone()
        };
        let (code, why) = match asked(home, version, &request) {
            Ok(done) if done.code == 0 => {
                errors = 0;
                print(io::stderr(), &done.err);
                match review::write(&done.out, service) {
                    Ok((folder, asking)) => {
                        print(io::stdout(), &format!("review: {}\n", folder.display()));
                        match asking {
                            Asking::Done => {}
                            Asking::NoKey => unasked.push(building.clone()),
                            Asking::Failed(why) => {
                                is_unanswered = true;
                                print(io::stderr(), &format!("{building}: {why}\n"));
                            }
                        }
                        continue;
                    }
                    Err(why) => (1, format!("{building}: no packet: {why}")),
                }
            }
            Ok(done) => {
                errors = 0;
                (done.code, done.err)
            }
            // two servers in a row that end are no building's fault
            Err(why) if errors > 0 || is_one => return Err(why),
            Err(why) => {
                errors += 1;
                (1, why.to_string())
            }
        };
        failed += 1;
        let why = why.trim_end();
        let named = if is_one || why.contains(building.as_str()) {
            ""
        } else {
            &format!("{building}: ")
        };
        print(io::stderr(), &format!("{named}{why}\n"));
        if is_one {
            return Ok(code);
        }
    }
    if !unasked.is_empty() {
        let words = [unasked.as_slice(), &options].concat().join(" ");
        let run = format!("not asked: run it as jev with-key -- scripts/assay review {words}\n");
        print(io::stderr(), &run);
    }
    Ok(match failed {
        0 if is_unanswered || !unasked.is_empty() => 2,
        0 => 0,
        _ => 1,
    })
}

fn asked(home: &Home, version: &Version, request: &Request) -> Result<Done> {
    home.check_socket_path(version)?;
    let mut why = String::new();
    for _ in 0..2 {
        let server = match (mark_used(home, version), connect(home, version)) {
            (true, Some(server)) => server,
            _ => start(home, version, &request.worktree)?,
        };
        let lost = match exchange(server, request, &waiting_for(home, version)) {
            Ok(done) => return Ok(done),
            Err(lost) => lost,
        };
        let may_repeat = match lost {
            Lost::Unsent => true,
            Lost::Ended | Lost::Cut => request.may_repeat,
            Lost::Unreadable(_) => false,
        };
        why = match lost {
            Lost::Unreadable(why) => format!("the server's answer cannot be read ({why})"),
            // A server that goes on lets go of a client that was suspended in the middle of a long
            // answer.
            Lost::Cut if connect(home, version).is_some() => {
                "the server let this client go before it had the whole answer: it was too slow, or \
                 suspended"
                    .to_owned()
            }
            _ if may_repeat => "the server ended twice before it answered".to_owned(),
            _ => "the server ended while it worked on this".to_owned(),
        };
        if !may_repeat {
            break;
        }
    }
    Err(with_log(why, home, version))
}

fn with_log(why: impl Display, home: &Home, version: &Version) -> Error {
    let log = home.server_log(version);
    Error(format!("{why}: its log is {}", log.display()))
}

/// What is said of a wait for an answer. A server that hangs cannot say it.
fn waiting_for(home: &Home, version: &Version) -> String {
    let pid = fs::read_to_string(home.server_lock(version)).unwrap_or_default();
    let log = home.server_log(version);
    format!(
        "waiting for the server, pid {}: its log is {}",
        pid.trim(),
        log.display()
    )
}

/// Prints a line for each server that runs, whatever its version. Starts none.
pub fn status(home: &Home, own: Option<&Version>, request: &Request) -> Result<i32> {
    let mut lines = String::new();
    for version in home.versions() {
        let Some(server) = connect(home, &version) else {
            continue;
        };
        let server = Until::new(&server, STATUS_WAIT).map_err(Error::new)?;
        let request = Request {
            version: version.0.clone(),
            ..request.clone()
        };
        // its limit ends the wait before it would be said
        let line = match exchange(server, &request, "") {
            Ok(done) => done.out.trim_end().to_owned(),
            Err(_) => format!(
                "{version}  does not answer: its log is {}",
                home.server_log(&version).display()
            ),
        };
        let mark = if own == Some(&version) {
            "  (this worktree's)"
        } else {
            ""
        };
        lines += &format!("{line}{mark}\n");
    }
    if lines.is_empty() {
        lines += "no server is running\n";
    }
    print(io::stdout(), &lines);
    Ok(0)
}

/// Ends the version's server, and returns once it is gone. Starts none.
pub fn stop(home: &Home, version: &Version, request: &Request) -> Result<i32> {
    let Some(mut server) = connect(home, version) else {
        print(io::stdout(), &format!("no server runs for {version}\n"));
        return Ok(0);
    };
    let ended = server.try_clone().map_err(Error::new)?;
    let waiting = waiting_for(home, version);
    let code = match exchange(&mut server, request, &waiting) {
        Ok(done) => done.print(),
        Err(Lost::Unreadable(why)) => {
            let why = format!("the server's answer cannot be read ({why})");
            return Err(with_log(why, home, version));
        }
        // it is gone, as was asked
        Err(Lost::Unsent | Lost::Ended | Lost::Cut) => 0,
    };
    // the server keeps this connection open until its end
    let _ = noticed(&format!("{waiting}. It finishes its jobs"), || {
        io::copy(&mut { ended }, &mut io::sink())
    });
    Ok(code)
}

struct Done {
    code: i32,
    out: String,
    err: String,
}

impl Done {
    fn print(self) -> i32 {
        print(io::stdout(), &self.out);
        print(io::stderr(), &self.err);
        self.code
    }
}

/// Whoever reads the output may have gone, and that is no failure of the work.
fn print(mut to: impl Write, text: &str) {
    let _ = to.write_all(text.as_bytes()).and_then(|()| to.flush());
}

/// Why there is no answer.
enum Lost {
    /// The server never had the whole request, so it has done nothing.
    Unsent,
    /// It had the request, and ended.
    Ended,
    /// The answer broke off in the middle.
    Cut,
    Unreadable(io::Error),
}

/// Sends the request, and says each `Waiting`; says `waiting` once when nothing comes for a while.
fn exchange(
    mut server: impl Read + Write,
    request: &Request,
    waiting: &str,
) -> std::result::Result<Done, Lost> {
    let read = |server: &mut _| match read_frame::<Reply>(server) {
        Ok(Some((reply, _))) => Ok(reply),
        Err(why) if why.kind() == ErrorKind::InvalidData => Err(Lost::Unreadable(why)),
        Err(why) if why.kind() == ErrorKind::UnexpectedEof => Err(Lost::Cut),
        Ok(None) | Err(_) => Err(Lost::Ended),
    };
    let mut reply = noticed_after(SAY_SILENT_AFTER, waiting, || {
        write_frame(&mut server, request, &[]).map_err(|_| Lost::Unsent)?;
        read(&mut server)
    })?;
    loop {
        if let Some(told) = reply.told() {
            eprintln!("{told}");
        }
        if let Reply::Done { code, out, err } = reply {
            return Ok(Done { code, out, err });
        }
        reply = read(&mut server)?;
    }
}

fn connect(home: &Home, version: &Version) -> Option<UnixStream> {
    UnixStream::connect(home.socket(version)).ok()
}

/// Keeps the version from being cleared. False when its folder is not made.
fn mark_used(home: &Home, version: &Version) -> bool {
    File::options()
        .append(true)
        .open(home.ready(version))
        .and_then(|ready| ready.set_modified(SystemTime::now()))
        .is_ok()
}

/// Runs `work`, and says `why` when it takes longer than `SAY_AFTER`.
fn noticed<T>(why: &str, work: impl FnOnce() -> T) -> T {
    noticed_after(SAY_AFTER, why, work)
}

fn noticed_after<T>(say_after: Duration, why: &str, work: impl FnOnce() -> T) -> T {
    let (working, done) = channel::<()>();
    thread::scope(|scope| {
        scope.spawn(move || {
            if done.recv_timeout(say_after) == Err(RecvTimeoutError::Timeout) {
                eprintln!("{why}");
            }
        });
        let result = work();
        drop(working);
        result
    })
}

/// The version's start lock, not taken yet.
fn start_lock(home: &Home, version: &Version) -> Result<File> {
    let path = home.start_lock(version);
    let locks = path.parent().unwrap_or(&home.root);
    fs::create_dir_all(locks).map_err(Error::at(locks))?;
    // Another user who could open a lock could hold it for ever. An older folder may be open.
    fs::set_permissions(&home.root, Permissions::from_mode(0o700))
        .map_err(Error::at(&home.root))?;
    File::options()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(Error::at(&path))
}

/// Whether a server of the version lives. Call it with its start lock held: for a moment it takes
/// the lock that a starting server needs.
fn is_held(home: &Home, version: &Version) -> bool {
    let lock = File::options()
        .append(true)
        .open(home.server_lock(version))
        .map(|file| file.try_lock());
    matches!(lock, Ok(Err(TryLockError::WouldBlock)))
}

/// Connects to the version's server after starting it, or finding that another client has.
///
/// The version's start lock is held from here until the new server listens. The processes started
/// below have it as their standard input, so it stays held when this client is killed meanwhile.
/// Starts of other versions go on beside it.
fn start(home: &Home, version: &Version, worktree: &Path) -> Result<UnixStream> {
    let lock = start_lock(home, version)?;
    noticed(
        "waiting for another client that is starting a server",
        || lock.lock(),
    )
    .map_err(Error::at(&home.start_lock(version)))?;

    // A server that lives answers soon, or is about to end: its line may be full for a moment.
    let found = noticed("waiting for a server that does not answer yet", || {
        loop {
            let server = connect(home, version);
            if server.is_some() || !is_held(home, version) {
                return server;
            }
            thread::sleep(Duration::from_millis(5));
        }
    });
    if let Some(server) = found {
        return Ok(server);
    }
    let node = find_node(worktree)?;
    if !mark_used(home, version) {
        // another client may be clearing old programs, and no version is made with this one yet
        let program = env::current_exe().and_then(File::open);
        let _ = program.and_then(|program| program.set_modified(SystemTime::now()));
        make_version(home, version, worktree, &node, &lock)?;
        clear_old(home, version);
    }
    launch(home, version, &node, &lock)?;
    connect(home, version)
        .ok_or_else(|| Error(format!("no answer at {}", home.socket(version).display())))
}

fn launch(home: &Home, version: &Version, node: &Path, lock: &File) -> Result<()> {
    let dir = home.version_dir(version);
    let program = dir.join("assay");
    let log_path = home.server_log(version);
    let log = File::options()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(Error::at(&log_path))?;
    let kept = KEPT_ENV
        .iter()
        .filter_map(|name| Some((name, env::var_os(name)?)));
    let mut server = Command::new(&program)
        .args(["serve", "--version", &version.0, "--node"])
        .arg(node)
        .current_dir(dir.join("code"))
        .env_clear()
        .envs(kept)
        .env("SFH_CACHE_DIR", home.cache())
        .process_group(0)
        .stdin(lock.try_clone().map_err(Error::new)?)
        .stdout(Stdio::piped())
        .stderr(log)
        .spawn()
        .map_err(Error::at(&program))?;
    let said = BufReader::new(server.stdout.take().expect("it is piped"));
    let listens = noticed("waiting for the server to start", || {
        said.lines()
            .map_while(io::Result::ok)
            .any(|line| line == SAYS_READY)
    });
    if listens {
        return Ok(());
    }
    let end = server.wait().map_err(Error::new)?;
    Err(Error(format!(
        "the server ended as it started ({end}): its log is {}",
        log_path.display()
    )))
}

/// Makes the version's folder: this program, and a copy of the worktree's code. It is made under
/// another name and renamed once it is found to be the version, so a folder with a version's name
/// is always whole.
fn make_version(
    home: &Home,
    version: &Version,
    worktree: &Path,
    node: &Path,
    lock: &File,
) -> Result<()> {
    let part = home.partial(version);
    remove(&part)?;
    let made = fill_version(&part, version, worktree, node, lock);
    if made.is_err() {
        let _ = remove(&part);
        return made;
    }
    let dir = home.version_dir(version);
    // a folder without `ready` was being cleared when its client was killed
    remove(&dir)?;
    fs::rename(&part, &dir).map_err(Error::at(&dir))
}

fn fill_version(
    part: &Path,
    version: &Version,
    worktree: &Path,
    node: &Path,
    lock: &File,
) -> Result<()> {
    DirBuilder::new()
        .mode(0o700)
        .create(part)
        .map_err(Error::at(part))?;
    let copied = Command::new(node)
        .args(["--import", "tsx"])
        .arg(worktree.join("pipeline/assayer/prepare.ts"))
        .args([worktree, part])
        .arg(&version.0)
        .current_dir(worktree)
        .env_remove("NODE_OPTIONS")
        .env_remove(KEY_NAME)
        .stdin(lock.try_clone().map_err(Error::new)?)
        .stdout(Stdio::null())
        .status()
        .map_err(Error::at(node))?;
    if !copied.success() {
        return Err(Error::new("the assayer's code could not be copied"));
    }
    let program = env::current_exe().map_err(Error::new)?;
    let code = part.join("code");
    // The program is of the code its folder is named for, which an edit since may have changed.
    let key = program_key(&code.join("rust"))?;
    let of_this_code = program
        .parent()
        .and_then(Path::file_name)
        .is_some_and(|name| name == key.as_str());
    if !of_this_code || version_of(&code, node)? != *version {
        return Err(Error::new(CHANGED));
    }
    fs::copy(&program, part.join("assay")).map_err(Error::at(&program))?;
    let ready = part.join("ready");
    fs::write(&ready, "").map_err(Error::at(&ready))
}

/// Removes what nobody has used for a while: the folders of versions that have no server, what was
/// left of making one, and the programs of no version that is kept.
fn clear_old(home: &Home, kept: &Version) {
    clear_versions(home, kept);
    if let Err(why) = clear_programs(home) {
        eprintln!("old programs could not be cleared: {why}");
    }
}

fn is_old(time: io::Result<SystemTime>) -> bool {
    time.is_ok_and(|time| time.elapsed().is_ok_and(|since| since > KEEP_VERSIONS))
}

/// Only what is named as a version is looked at: `assayer/` holds other folders too. Each is looked
/// at and removed with its own start lock; one that somebody has is in use.
fn clear_versions(home: &Home, kept: &Version) {
    for version in home.versions() {
        if version == *kept {
            continue;
        }
        let Some(_lock) = try_start_lock(home, &version) else {
            continue;
        };
        let ready = home.ready(&version);
        let is_used = ready.exists() && !is_old(modified(&ready));
        if is_used || is_held(home, &version) {
            continue;
        }
        // `ready` first, so that a folder cleared halfway is not taken for a whole one
        let _ = fs::remove_file(ready);
        if let Err(why) = remove(&home.version_dir(&version)) {
            eprintln!("an old version could not be cleared: {why}");
        }
    }
    for (version, partial) in home.partials() {
        if !is_old(modified(&partial)) || try_start_lock(home, &version).is_none() {
            continue;
        }
        if let Err(why) = remove(&partial) {
            eprintln!("an old copy could not be cleared: {why}");
        }
    }
}

/// None when somebody has the version's start lock.
fn try_start_lock(home: &Home, version: &Version) -> Option<File> {
    let lock = start_lock(home, version).ok()?;
    lock.try_lock().ok()?;
    Some(lock)
}

fn modified(path: &Path) -> io::Result<SystemTime> {
    fs::metadata(path)?.modified()
}

/// Removes the old programs that no version's folder was made with, and what killed builds left. The
/// folders stay with their `lock`, for the reason that the start locks do.
fn clear_programs(home: &Home) -> Result<()> {
    let mut used = Vec::new();
    for version in home.versions() {
        used.push(program_key(&home.version_dir(&version).join("code/rust"))?);
    }
    for (key, folder) in home.programs() {
        // Held until this folder is done. Without a program that locks there is no such file.
        let lock = File::options().append(true).open(folder.join("lock")).ok();
        if lock.as_ref().is_some_and(|lock| lock.try_lock().is_err()) {
            // a build has it
            continue;
        }
        let program = folder.join("assay");
        if !used.contains(&key) && is_old(modified(&program)) {
            fs::remove_file(&program).map_err(Error::at(&program))?;
        }
        for (pid, build) in builds_in(&folder) {
            if !lives(pid) {
                remove(&build)?;
            }
        }
    }
    Ok(())
}

/// The folders `build.<pid>` that scripts/assay builds in.
fn builds_in(folder: &Path) -> Vec<(i32, PathBuf)> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            let pid = path.file_name()?.to_str()?.strip_prefix("build.")?;
            Some((pid.parse().ok()?, path))
        })
        .collect()
}

fn lives(pid: i32) -> bool {
    Pid::from_raw(pid).is_some_and(|pid| test_kill_process(pid) != Err(Errno::SRCH))
}

fn remove(dir: &Path) -> Result<()> {
    match fs::remove_dir_all(dir) {
        Err(why) if why.kind() != io::ErrorKind::NotFound => Err(Error::at(dir)(why)),
        _ => Ok(()),
    }
}
