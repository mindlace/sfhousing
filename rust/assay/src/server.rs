use std::ffi::OsString;
use std::fmt::Display;
use std::fs::{self, File, Permissions};
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::AsFd;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::process::{Resource, getrlimit, setrlimit};

use sfh_evidence::photo::Fetches;
use sfh_evidence::{EvidenceCache, Fetch};
use sfh_measure::Points;

use crate::commands::times::Times;
use crate::commands::words::{Words, parse};
use crate::commands::{self, Answer, Job, Kept, Stop, Tools};
use crate::log::log;
use crate::process::taken;
use crate::shape_file::Texts;
use crate::until::Until;
use crate::{
    City, Error, Home, Line, Reply, Request, Result, Room, Slots, Version, WorkerLimits, Workers,
    read_frame, write_frame,
};

/// The line on standard output once the server listens. Nothing else is written there.
pub(crate) const SAYS_READY: &str = "ready";
/// How often a server with nothing to do looks whether its socket is still there.
const LOOK_EVERY: Duration = Duration::from_secs(5);
/// Enough for 200 clients at once with their files, where a shell allows 256.
const OPEN_FILES: u64 = 4096;
/// The evidence kept in memory: points, with a cloud or two of each building. Fifty agents at large
/// buildings ask about some 54 of them at a time, which 1 GB does not hold.
const EVIDENCE_BYTES: usize = 3_000_000_000;
/// The processors left to all else by the calls that are answered from memory.
const PROCESSORS_LEFT: usize = 4;
/// Buildings whose mesh of today is kept: 1.8 MB for one of 25,000 triangles.
const TODAY_KEPT: usize = 50;
/// Buildings whose first draft is kept: six numbers each.
const DRAFTS_KEPT: usize = 1000;
/// How long the process that makes the city's tables may take. It takes 40 s alone and 59 s beside 14
/// busy processes, and may first wait as long for another that makes the same.
const CITY_LIMIT: Duration = Duration::from_secs(600);

pub struct ServerOptions {
    pub home: Home,
    pub version: Version,
    /// With no request for this long the server ends.
    pub idle: Duration,
    /// How long a client may take to send its whole request, and then to take its whole answer. One
    /// that is suspended or slower is let go, so that it does not keep the server from ending.
    pub client_wait: Duration,
    /// A job that waits longer than this for its turn is told so.
    pub say_after: Duration,
    /// The command that starts a Node worker, and the one that makes the city's tables. Both run in
    /// the version's `code/`.
    pub worker: Vec<OsString>,
    pub city: Vec<OsString>,
    pub limits: WorkerLimits,
    /// The most jobs at once on the machine.
    pub jobs: usize,
    /// The folder of the LiDAR survey's files, and where one that it lacks comes from.
    pub survey: PathBuf,
    pub survey_fetch: Arc<dyn Fetch>,
    /// The folder that keeps the City's photos, and where a tile that it lacks comes from.
    pub imagery: PathBuf,
    pub photo_fetch: Arc<dyn Fetch>,
}

struct State {
    /// Connections being answered, whatever they ask.
    open: usize,
    /// Those of them that count as use.
    in_use: usize,
    /// When the last request came or was answered; `status` is none.
    last_used: Instant,
    /// The commands that ran to their end, whatever came of them.
    done: u64,
    /// The clients that asked for the end. They are let go by it.
    stopped_by: Vec<UnixStream>,
}

struct Server {
    options: ServerOptions,
    tools: Tools,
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
    let code = dir.join("code");
    let slots = Slots::open(&home.slots(), options.jobs)?;
    let server = Arc::new(Server {
        tools: Tools {
            city: City::new(
                options.city.clone(),
                code.clone(),
                options.say_after,
                CITY_LIMIT,
            ),
            line: Line::new(slots, options.say_after),
            room: Room::new(
                thread::available_parallelism()
                    .map_or(1, |all| all.get().saturating_sub(PROCESSORS_LEFT)),
                options.say_after,
            ),
            workers: Workers::new(options.worker.clone(), code, options.limits.clone()),
            evidence: EvidenceCache::new(EVIDENCE_BYTES),
            survey: options.survey.clone(),
            survey_fetch: options.survey_fetch.clone(),
            imagery: options.imagery.clone(),
            photo_fetch: options.photo_fetch.clone(),
            photo_fetches: Fetches::default(),
            say_after: options.say_after,
            texts: Texts::default(),
            ept: Kept::default(),
            sites: Kept::default(),
            today: Kept::at_most(TODAY_KEPT),
            drafts: Kept::at_most(DRAFTS_KEPT),
        },
        options,
        wake,
        state: Mutex::new(State {
            open: 0,
            in_use: 0,
            last_used: Instant::now(),
            done: 0,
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
    log(format!("{version} listens, pid {}", process::id()));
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
    // a thread may still hold `server`, whose end would come with the process's
    server.tools.workers.end_idle();
    log(format!("{version} ends, pid {}", process::id()));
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
            log(format!("the limit of open files stays as it is: {why}"));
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
                log(format!("a client could not be let in: {why}"));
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
            log(format!("a client could not be answered: {why}"));
        }
    }

    fn answer(&self, stream: UnixStream) {
        let request = Until::new(&stream, self.options.client_wait)
            .and_then(|mut from| read_frame::<Request>(&mut from));
        let request = match request {
            Ok(Some((request, _))) => request,
            Ok(None) => return,
            Err(why) => return log(format!("a request could not be read: {why}")),
        };
        let client = Client {
            stream: &stream,
            wait: self.options.client_wait,
        };
        // whoever left while it waited gets no answer
        if let Some(reply) = self.reply_to(&request, &client) {
            client.say(&reply);
        }
        let is_mine = request.version == self.options.version.0;
        if is_mine && request.words.first().is_some_and(|word| word == "stop") {
            self.state().stopped_by.push(stream);
        }
    }

    /// None when the client left while it waited.
    fn reply_to(&self, request: &Request, client: &Client) -> Option<Reply> {
        let version = &self.options.version;
        if request.version != version.0 {
            return Some(refusal(format!(
                "this server is of version {version} and does not answer for {}",
                request.version
            )));
        }
        let words: Vec<&str> = request.words.iter().map(String::as_str).collect();
        match words[..] {
            ["status"] => Some(done(self.status_line())),
            ["stop"] => Some(done(format!("{version} ends, pid {}\n", process::id()))),
            _ => {
                let _use = Use::begin(self);
                self.work(request, client)
            }
        }
    }

    /// Runs an agent's command. A client that leaves stops it only while it waits: a large `try` may
    /// have had its mesh checked by then, and leaves no line in the log.
    fn work(&self, request: &Request, client: &Client) -> Option<Reply> {
        let asked = match parse(&request.words) {
            Ok(Words::Asked(asked)) => asked,
            Ok(Words::Help(text)) => return Some(done(text.to_owned())),
            Err(why) => return Some(refusal(why)),
        };
        let job = Job {
            tools: &self.tools,
            request,
            asked: &asked,
            gone: &|| client.is_gone(),
            say: &|reply| client.say(&reply),
            times: Times::default(),
        };
        let began = Instant::now();
        let reply = match commands::run(&job) {
            Ok(Answer { code, out, err }) => Reply::Done { code, out, err },
            Err(Stop::Gone) => return None,
            Err(Stop::Refused { why, code }) => Reply::Done {
                code,
                out: String::new(),
                err: format!("{why}\n"),
            },
            Err(Stop::Failed(why)) => self.failure(why),
        };
        self.state().done += 1;
        if let Reply::Done { code, .. } = &reply {
            // the command and its building
            let asked = request.words[..request.words.len().min(2)].join(" ");
            log(format!(
                "job {}: code {code}, {:.2} s: {}",
                asked.escape_debug(),
                began.elapsed().as_secs_f64(),
                job.times
            ));
        }
        Some(reply)
    }

    /// A failure of the server's own, which its log may tell more of.
    fn failure(&self, why: impl Display) -> Reply {
        let log = self.options.home.server_log(&self.options.version);
        refusal(format!("{why}: the server's log is {}", log.display()))
    }

    fn status_line(&self) -> String {
        let mut pids = self.tools.workers.pids();
        let workers = match pids.len() {
            1 => "1 worker".to_owned(),
            count => format!("{count} workers"),
        };
        pids.push(process::id());
        let memory = taken(&pids).map_or("?".to_owned(), |all| {
            let bytes: u64 = all.iter().map(|one| one.bytes).sum();
            (bytes / 1_000_000).to_string()
        });
        let line = self.tools.line.counts();
        let kept = self.tools.evidence.count_of::<Points>();
        let (_, kept_bytes) = self.tools.evidence.held();
        let photos = self.tools.photo_fetches.calls();
        let room = self.tools.room.counts();
        let state = self.state();
        let idle = if state.in_use > 0 {
            Duration::ZERO
        } else {
            state.last_used.elapsed()
        };
        format!(
            "{}  pid {}  {memory} MB with {workers}  {} running  {} waiting  {} done  \
             longest wait {} s  {kept} buildings' evidence, {} MB  {photos} waiting for photos  \
             {} answered from memory  {} waiting for a place there  idle {} min\n",
            self.options.version,
            process::id(),
            line.running,
            line.waiting,
            state.done,
            line.longest_wait.as_secs(),
            kept_bytes / 1_000_000,
            room.inside,
            room.waiting,
            idle.as_secs() / 60
        )
    }
}

/// Who asked, for as long as it is there.
struct Client<'a> {
    stream: &'a UnixStream,
    /// How long it may take for each reply.
    wait: Duration,
}

impl Client<'_> {
    fn say(&self, reply: &Reply) {
        let given =
            Until::new(self.stream, self.wait).and_then(|mut to| write_frame(&mut to, reply, &[]));
        if let Err(why) = given {
            log(format!("an answer could not be given: {why}"));
        }
    }

    /// Whether it has closed its end. A client says nothing after its request, so there is nothing
    /// to read but that.
    fn is_gone(&self) -> bool {
        let mut stream = [PollFd::new(self.stream, PollFlags::IN)];
        let now = Timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        poll(&mut stream, Some(&now)).is_ok_and(|ready| ready > 0)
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
struct Use<'a>(&'a Server);

impl Use<'_> {
    fn begin(server: &Server) -> Use<'_> {
        let mut state = server.state();
        state.in_use += 1;
        state.last_used = Instant::now();
        drop(state);
        Use(server)
    }
}

impl Drop for Use<'_> {
    fn drop(&mut self) {
        let mut state = self.0.state();
        state.in_use -= 1;
        state.last_used = Instant::now();
    }
}
