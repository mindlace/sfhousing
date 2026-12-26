use std::ffi::OsString;
use std::fs::{self, File, Permissions};
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::AsFd;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{self, Command};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::process::{Resource, getrlimit, setrlimit};

use crate::{Error, Home, Reply, Request, Result, Version, read_frame, write_frame};

/// The line on standard output once the server listens. Nothing else is written there.
pub(crate) const SAYS_READY: &str = "ready";
/// How often a server with nothing to do looks whether its socket is still there.
const LOOK_EVERY: Duration = Duration::from_secs(5);
/// Enough for 200 clients at once with their files, where a shell allows 256.
const OPEN_FILES: u64 = 4096;

pub struct ServerOptions {
    pub home: Home,
    pub version: Version,
    /// With no request for this long the server ends.
    pub idle: Duration,
    /// How long a client may take to send its whole request, and then to take its whole answer. One
    /// that is suspended or slower is let go, so that it does not keep the server from ending.
    pub client_wait: Duration,
    /// The command that starts a Node worker, and the one that makes the city's tables.
    pub worker: Vec<OsString>,
    pub city: Vec<OsString>,
    /// The most jobs at once on the machine.
    pub jobs: usize,
}

struct State {
    /// Connections being answered, whatever they ask.
    open: usize,
    running: usize,
    waiting: usize,
    longest_wait: Duration,
    /// When the last request came or was answered; `status` is none.
    last_used: Instant,
    /// The clients that asked for the end. They are let go by it.
    stopped_by: Vec<UnixStream>,
}

struct Server {
    options: ServerOptions,
    state: Mutex<State>,
    /// A byte here wakes the loop that accepts.
    wake: UnixStream,
}

/// Answers requests until none has come for `idle`, or one asks for the end. It holds the version's
/// `server.lock` as long as it lives, and nobody else binds or removes the socket.
pub fn serve(options: ServerOptions) -> Result<()> {
    allow_open_files();
    let (home, version) = (options.home.clone(), options.version.clone());
    home.check_socket_path(&version)?;
    let dir = home.version_dir(&version);
    fs::set_permissions(&dir, Permissions::from_mode(0o700)).map_err(Error::at(&dir))?;

    let (woken, wake) = UnixStream::pair().map_err(Error::new)?;
    woken.set_nonblocking(true).map_err(Error::new)?;
    wake.set_nonblocking(true).map_err(Error::new)?;
    let server = Arc::new(Server {
        options,
        wake,
        state: Mutex::new(State {
            open: 0,
            running: 0,
            waiting: 0,
            longest_wait: Duration::ZERO,
            last_used: Instant::now(),
            stopped_by: Vec::new(),
        }),
    });
    // after `server`, so that it is free when the clients that asked for the end are let go
    let _lock = hold_lock(&home.server_lock(&version))?;
    let socket = Socket::bind(home.socket(&version))?;
    // The client that started this holds the start lock through standard input: let others come.
    if let Ok(input) = io::stdin().as_fd().try_clone_to_owned() {
        let _ = File::from(input).unlock();
    }
    eprintln!("{version} listens, pid {}", process::id());
    // whoever reads it may have gone
    let _ = writeln!(io::stdout(), "{SAYS_READY}");

    let mut is_ending = false;
    loop {
        let accepts = accept_all(&server, &socket.listener);
        if !is_ending && (server.is_over() || !socket.is_there()) {
            // Whoever connected before this line is still answered: the loop accepts once more.
            socket.unlink();
            is_ending = true;
            continue;
        }
        if is_ending && server.state().open == 0 {
            break;
        }
        let timeout = if accepts {
            server.time_to_look()
        } else {
            Duration::from_millis(50)
        };
        wait(&woken, accepts.then_some(&socket.listener), timeout);
    }
    eprintln!("{version} ends, pid {}", process::id());
    Ok(())
}

/// The version's socket, and which file it is: another server may have made one in its place when
/// the folder was removed under this one.
struct Socket {
    listener: UnixListener,
    path: PathBuf,
    file: (u64, u64),
}

impl Socket {
    /// Only for the holder of the server lock: a socket that is there is a dead server's.
    fn bind(path: PathBuf) -> Result<Socket> {
        match fs::remove_file(&path) {
            Err(why) if why.kind() != ErrorKind::NotFound => return Err(Error::at(&path)(why)),
            _ => {}
        }
        let listener = UnixListener::bind(&path).map_err(Error::at(&path))?;
        // its folder is this user's alone already
        fs::set_permissions(&path, Permissions::from_mode(0o600)).map_err(Error::at(&path))?;
        listener.set_nonblocking(true).map_err(Error::at(&path))?;
        let file = file_id(&path).map_err(Error::at(&path))?;
        Ok(Socket {
            listener,
            path,
            file,
        })
    }

    fn is_there(&self) -> bool {
        file_id(&self.path).is_ok_and(|file| file == self.file)
    }

    fn unlink(&self) {
        if self.is_there() {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn file_id(path: &Path) -> io::Result<(u64, u64)> {
    fs::symlink_metadata(path).map(|found| (found.dev(), found.ino()))
}

/// Takes the lock for good, and leaves this process's id in its file.
fn hold_lock(path: &Path) -> Result<File> {
    let mut lock = File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .open(path)
        .map_err(Error::at(path))?;
    lock.try_lock()
        .map_err(|why| Error(format!("{}: another server has it ({why})", path.display())))?;
    lock.set_len(0)
        .and_then(|()| writeln!(lock, "{}", process::id()))
        .map_err(Error::at(path))?;
    Ok(lock)
}

fn allow_open_files() {
    let mut limit = getrlimit(Resource::Nofile);
    let wanted = limit
        .maximum
        .map_or(OPEN_FILES, |most| most.min(OPEN_FILES));
    if limit.current.is_some_and(|now| now < wanted) {
        limit.current = Some(wanted);
        if let Err(why) = setrlimit(Resource::Nofile, limit) {
            eprintln!("the limit of open files stays as it is: {why}");
        }
    }
}

/// Answers everyone who has connected, each on a thread. False when there is no room for more now.
fn accept_all(server: &Arc<Server>, listener: &UnixListener) -> bool {
    loop {
        match listener.accept() {
            Ok((stream, _)) => server.admit(stream),
            Err(why) if why.kind() == ErrorKind::WouldBlock => return true,
            Err(why) if why.kind() == ErrorKind::Interrupted => {}
            Err(why) => {
                eprintln!("a client could not be let in: {why}");
                return false;
            }
        }
    }
}

/// Until someone connects, an answer is given, or the time is over.
fn wait(woken: &UnixStream, listener: Option<&UnixListener>, timeout: Duration) {
    let mut awaited = vec![PollFd::new(woken, PollFlags::IN)];
    awaited.extend(listener.map(|listener| PollFd::new(listener, PollFlags::IN)));
    let timeout = Timespec {
        tv_sec: timeout.as_secs() as _,
        tv_nsec: timeout.subsec_nanos() as _,
    };
    // a signal ends it early, which does no harm
    let _ = poll(&mut awaited, Some(&timeout));
    let mut bytes = [0; 64];
    while matches!((&mut { woken }).read(&mut bytes), Ok(read) if read > 0) {}
}

impl Server {
    fn state(&self) -> MutexGuard<'_, State> {
        // counters, whole after every line: a panic elsewhere does not spoil them
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn is_over(&self) -> bool {
        let state = self.state();
        let is_idle = state.open == 0 && state.last_used.elapsed() >= self.options.idle;
        !state.stopped_by.is_empty() || is_idle
    }

    fn time_to_look(&self) -> Duration {
        let state = self.state();
        if state.open > 0 {
            return LOOK_EVERY;
        }
        let left = self.options.idle.saturating_sub(state.last_used.elapsed());
        left.min(LOOK_EVERY)
    }

    fn admit(self: &Arc<Server>, stream: UnixStream) {
        self.state().open += 1;
        let open = Open(Arc::clone(self));
        // with no thread to be had, dropping the task lets the client go
        let task = move || {
            let open = open;
            open.0.answer(stream);
        };
        if let Err(why) = thread::Builder::new().spawn(task) {
            eprintln!("a client could not be answered: {why}");
        }
    }

    fn answer(&self, stream: UnixStream) {
        // an accepted socket has the listener's mode on macOS
        let request = stream.set_nonblocking(false).and_then(|()| {
            read_frame::<Request>(&mut Until::new(&stream, self.options.client_wait))
        });
        let request = match request {
            Ok(Some((request, _))) => request,
            Ok(None) => return,
            Err(why) => return eprintln!("a request could not be read: {why}"),
        };
        let reply = self.reply_to(&request);
        let mut to = Until::new(&stream, self.options.client_wait);
        if let Err(why) = write_frame(&mut to, &reply, &[]) {
            eprintln!("an answer could not be given: {why}");
        }
        let is_mine = request.version == self.options.version.0;
        if is_mine && request.words.first().is_some_and(|word| word == "stop") {
            self.state().stopped_by.push(stream);
        }
    }

    fn reply_to(&self, request: &Request) -> Reply {
        let version = &self.options.version;
        if request.version != version.0 {
            return refusal(format!(
                "this server is of version {version} and does not answer for {}",
                request.version
            ));
        }
        match request.words.first().map(String::as_str) {
            Some("status") => done(self.status_line()),
            Some("stop") => done(format!("{version} ends, pid {}\n", process::id())),
            Some("start") => {
                let _job = Job::begin(self);
                done(format!("{version} runs, pid {}\n", process::id()))
            }
            _ => refusal(format!("unknown command: {}", request.words.join(" "))),
        }
    }

    fn status_line(&self) -> String {
        let memory = resident_kib(&[process::id()])
            .map_or("?".to_owned(), |kib| (kib * 1024 / 1_000_000).to_string());
        let state = self.state();
        let idle = if state.running > 0 {
            Duration::ZERO
        } else {
            state.last_used.elapsed()
        };
        format!(
            "{}  pid {}  {memory} MB  {} running  {} waiting  longest wait {} s  idle {} min\n",
            self.options.version,
            process::id(),
            state.running,
            state.waiting,
            state.longest_wait.as_secs(),
            idle.as_secs() / 60
        )
    }
}

/// A client's stream up to a moment, whatever the number of reads and writes: a limit on each would
/// let a client that takes a byte now and then go on for ever.
struct Until<'a> {
    stream: &'a UnixStream,
    end: Instant,
}

impl Until<'_> {
    fn new(stream: &UnixStream, wait: Duration) -> Until<'_> {
        Until {
            stream,
            end: Instant::now() + wait,
        }
    }

    fn left(&self) -> io::Result<Option<Duration>> {
        let left = self.end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(ErrorKind::TimedOut.into());
        }
        Ok(Some(left))
    }
}

impl Read for Until<'_> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.stream.set_read_timeout(self.left()?)?;
        self.stream.read(bytes)
    }
}

impl Write for Until<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.stream.set_write_timeout(self.left()?)?;
        self.stream.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn done(out: String) -> Reply {
    Reply::Done {
        code: 0,
        out,
        err: String::new(),
    }
}

fn refusal(why: String) -> Reply {
    Reply::Done {
        code: 2,
        out: String::new(),
        err: format!("{why}\n"),
    }
}

/// The resident memory of the processes together. None when it cannot be told.
fn resident_kib(pids: &[u32]) -> Option<u64> {
    let pids: Vec<String> = pids.iter().map(u32::to_string).collect();
    let ps = Command::new("ps")
        .args(["-o", "rss=", "-p", &pids.join(",")])
        .output()
        .ok()?;
    let lines = String::from_utf8(ps.stdout).ok()?;
    lines
        .lines()
        .map(|line| line.trim().parse::<u64>())
        .sum::<std::result::Result<_, _>>()
        .ok()
}

/// A connection being answered.
struct Open(Arc<Server>);

impl Drop for Open {
    fn drop(&mut self) {
        self.0.state().open -= 1;
        // a full pipe wakes the loop as well
        let _ = (&self.0.wake).write(&[0]);
    }
}

/// A request that keeps the server up.
struct Job<'a>(&'a Server);

impl Job<'_> {
    fn begin(server: &Server) -> Job<'_> {
        let mut state = server.state();
        state.running += 1;
        state.last_used = Instant::now();
        drop(state);
        Job(server)
    }
}

impl Drop for Job<'_> {
    fn drop(&mut self) {
        let mut state = self.0.state();
        state.running -= 1;
        state.last_used = Instant::now();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_client_that_takes_nothing_is_let_go() {
        let (stream, client) = UnixStream::pair().unwrap();
        // the thread ends in any case: the client's side closes when the test gives up on it
        let (tell, told) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let answer = done("x".repeat(8_000_000));
            let mut to = Until::new(&stream, Duration::from_millis(100));
            tell.send(write_frame(&mut to, &answer, &[]))
        });
        let written = told.recv_timeout(Duration::from_secs(20)).expect("an end");
        drop(client);
        let kind = written.unwrap_err().kind();
        assert!(
            matches!(kind, ErrorKind::WouldBlock | ErrorKind::TimedOut),
            "{kind}"
        );
    }

    #[test]
    fn a_client_that_takes_a_little_at_a_time_is_let_go_too() {
        let (stream, mut client) = UnixStream::pair().unwrap();
        let slow = thread::spawn(move || {
            let mut bytes = [0; 512];
            while matches!(client.read(&mut bytes), Ok(read) if read > 0) {
                thread::sleep(Duration::from_millis(5));
            }
        });
        let answer = done("x".repeat(8_000_000));
        let mut to = Until::new(&stream, Duration::from_millis(100));
        assert!(write_frame(&mut to, &answer, &[]).is_err());
        drop(stream);
        slow.join().unwrap();
    }
}
