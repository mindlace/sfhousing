use std::env;
use std::fmt::Display;
use std::fs::{self, DirBuilder, File, Permissions, TryLockError};
use std::io::{self, BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::thread;
use std::time::{Duration, SystemTime};

use crate::server::SAYS_READY;
use crate::{
    Error, Home, Reply, Request, Result, Version, find_node, program_key, read_frame, version_of,
    write_frame,
};

/// A wait longer than this is said.
const SAY_AFTER: Duration = Duration::from_secs(5);
/// A version nobody has called for this long is cleared.
const KEEP_VERSIONS: Duration = Duration::from_secs(14 * 24 * 60 * 60);
/// `status` does not wait longer for a server that hangs.
const STATUS_WAIT: Duration = Duration::from_secs(2);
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
    home.check_socket_path(version)?;
    for _ in 0..2 {
        let server = match (mark_used(home, version), connect(home, version)) {
            (true, Some(server)) => server,
            _ => start(home, version, &request.worktree)?,
        };
        let why = match exchange(server, request, &waiting_for(home, version)) {
            Ok(done) => return Ok(done.print()),
            Err(Lost::Unsent) => continue,
            Err(Lost::Ended) if request.may_repeat => continue,
            Err(Lost::Ended) => "the server ended while it worked on this".to_owned(),
            Err(Lost::Unreadable(why)) => format!("the server's answer cannot be read ({why})"),
        };
        return Err(with_log(why, home, version));
    }
    let twice = "the server ended twice before it answered";
    Err(with_log(twice, home, version))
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
        server
            .set_read_timeout(Some(STATUS_WAIT))
            .map_err(Error::new)?;
        let request = Request {
            version: version.0.clone(),
            ..request.clone()
        };
        // the read's limit ends the wait before it would be said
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
        Err(Lost::Unsent | Lost::Ended) => 0,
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
    Unreadable(io::Error),
}

/// Sends the request, and says each `Waiting`; says `waiting` once when nothing comes for a while.
fn exchange(
    mut server: impl Read + Write,
    request: &Request,
    waiting: &str,
) -> std::result::Result<Done, Lost> {
    let read = |server: &mut _| match read_frame(server) {
        Ok(Some((reply, _))) => Ok(reply),
        Err(why) if why.kind() == ErrorKind::InvalidData => Err(Lost::Unreadable(why)),
        Ok(None) | Err(_) => Err(Lost::Ended),
    };
    let mut reply = noticed(waiting, || {
        write_frame(&mut server, request, &[]).map_err(|_| Lost::Unsent)?;
        read(&mut server)
    })?;
    loop {
        match reply {
            Reply::Done { code, out, err } => return Ok(Done { code, out, err }),
            Reply::Waiting {
                seconds,
                ahead,
                why,
            } => eprintln!("waiting for {seconds} s, {ahead} ahead: {why}"),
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
    let (working, done) = channel::<()>();
    thread::scope(|scope| {
        scope.spawn(move || {
            if done.recv_timeout(SAY_AFTER) == Err(RecvTimeoutError::Timeout) {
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
    let part = home.root.join(format!("{version}.partial"));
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

/// Removes the folders of versions that have no server and that nobody has called for a while.
/// Only what is named as a version is looked at: `assayer/` holds other folders too. Each is looked
/// at and removed with its own start lock; one that somebody has is in use.
fn clear_old(home: &Home, kept: &Version) {
    for version in home.versions() {
        if version == *kept {
            continue;
        }
        let Ok(lock) = start_lock(home, &version) else {
            continue;
        };
        if lock.try_lock().is_err() {
            continue;
        }
        let used = fs::metadata(home.ready(&version)).and_then(|ready| ready.modified());
        let is_old = used.map_or(true, |used| {
            used.elapsed().is_ok_and(|since| since > KEEP_VERSIONS)
        });
        if !is_old || is_held(home, &version) {
            continue;
        }
        // `ready` first, so that a folder cleared halfway is not taken for a whole one
        let _ = fs::remove_file(home.ready(&version));
        if let Err(why) = remove(&home.version_dir(&version)) {
            eprintln!("an old version could not be cleared: {why}");
        }
    }
}

fn remove(dir: &Path) -> Result<()> {
    match fs::remove_dir_all(dir) {
        Err(why) if why.kind() != io::ErrorKind::NotFound => Err(Error::at(dir)(why)),
        _ => Ok(()),
    }
}
