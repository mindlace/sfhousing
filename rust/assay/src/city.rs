use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use crate::log::log;
use crate::process::spawn;
use crate::{Error, Reply, Result};

const READING: &str = "reading the city, once for these sources (about a minute)";
/// How often one that waits looks whether its client is still there.
const LOOK_EVERY: Duration = Duration::from_millis(250);
/// How often the command is looked at for its end.
const TRY_EVERY: Duration = Duration::from_millis(20);
/// How long the output of a command that has ended is waited for.
const READ_WAIT: Duration = Duration::from_secs(5);

/// The city's tables, which the workers read. A process of its own makes them when they are
/// missing, before the first worker starts and outside the slots and the workers' limits: it takes
/// about 5 GB. The lock in `openCity` (pipeline/steps/towers-building.ts) keeps two servers from
/// making the same.
pub struct City {
    /// Prints the path of the tables' file once it is there.
    command: Vec<OsString>,
    folder: PathBuf,
    say_after: Duration,
    /// How long the command may take.
    limit: Duration,
    /// The last run of the command, or the one going on.
    run: Mutex<Option<Arc<Run>>>,
}

/// The path of the tables' file, or why there is none.
type Made = std::result::Result<PathBuf, String>;

/// One run of the command, and how it ended.
#[derive(Default)]
struct Run {
    end: Mutex<Option<Made>>,
    ended: Condvar,
}

impl Run {
    fn end(&self) -> MutexGuard<'_, Option<Made>> {
        self.end.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether a new run is needed: this one failed, or its file was taken away since.
    fn is_spent(&self) -> bool {
        match &*self.end() {
            None => false,
            Some(Ok(file)) => !file.exists(),
            Some(Err(_)) => true,
        }
    }
}

impl City {
    /// `command` is run in `folder`, and stopped when it takes over `limit`.
    pub fn new(
        command: Vec<OsString>,
        folder: PathBuf,
        say_after: Duration,
        limit: Duration,
    ) -> City {
        City {
            command,
            folder,
            say_after,
            limit,
            run: Mutex::default(),
        }
    }

    /// Waits until the tables are there. None when the client left meanwhile; they are made all the
    /// same. A failure is told to all who waited for it, and the next one tries again.
    pub fn wait(&self, gone: &dyn Fn() -> bool, said: &mut dyn FnMut(Reply)) -> Option<Result<()>> {
        let run = self.run();
        let started = Instant::now();
        let mut is_told = false;
        loop {
            if let Some(end) = &*run.end() {
                let failed = |why: &String| Error(format!("the city could not be read: {why}"));
                return Some(end.as_ref().map(|_| ()).map_err(failed));
            }
            if gone() {
                return None;
            }
            let waited = started.elapsed();
            if !is_told && waited >= self.say_after {
                is_told = true;
                said(Reply::Waiting {
                    seconds: u32::try_from(waited.as_secs()).unwrap_or(u32::MAX),
                    ahead: 0,
                    why: READING.into(),
                });
            }
            let mut pause = LOOK_EVERY;
            if !is_told {
                pause = pause.min(self.say_after - waited);
            }
            let end = run.end();
            if end.is_none() {
                drop(run.ended.wait_timeout(end, pause));
            }
        }
    }

    /// The run to wait for. A thread of its own waits for a new one, since any client may leave.
    fn run(&self) -> Arc<Run> {
        let mut last = self.run.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(run) = last.as_ref().filter(|run| !run.is_spent()) {
            return Arc::clone(run);
        }
        let run = Arc::new(Run::default());
        *last = Some(Arc::clone(&run));
        let (command, folder, limit) = (self.command.clone(), self.folder.clone(), self.limit);
        begin(thread::Builder::new(), &run, move || {
            make(&command, folder, limit)
        });
        run
    }
}

/// Starts the thread that runs `make`, whose result ends the run.
fn begin(thread: thread::Builder, run: &Arc<Run>, make: impl FnOnce() -> Made + Send + 'static) {
    let ends = Ends(Arc::clone(run));
    // with no thread to be had, dropping this closure ends the run
    let begun = thread.spawn(move || ends.with(make()));
    if let Err(why) = begun {
        log(format!("no thread to make the city's tables: {why}"));
    }
}

/// Ends its run when it is dropped, however that comes about: whoever waits would wait for ever.
struct Ends(Arc<Run>);

impl Ends {
    fn with(&self, made: Made) {
        self.0.end().get_or_insert(made);
        self.0.ended.notify_all();
    }
}

impl Drop for Ends {
    fn drop(&mut self) {
        self.with(Err("the server could not see to it".into()));
    }
}

/// Runs the command and gives the last line it prints, or what it says of its failure.
fn make(command: &[OsString], folder: PathBuf, limit: Duration) -> Made {
    let [program, words @ ..] = command else {
        return Err("no command".into());
    };
    let mut making = Command::new(program);
    making
        .args(words)
        .current_dir(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let started = Instant::now();
    let child = spawn(&mut making).map_err(|why| format!("{}: {why}", program.display()))?;
    let mut child = Stopped(child);
    let read = |why: io::Error| why.to_string();
    let printed = Lines::of(child.0.stdout.take(), |_| {}).map_err(read)?;
    // its errors go into the log as they come
    let errors = Lines::of(child.0.stderr.take(), |line| log(line)).map_err(read)?;
    let end = loop {
        match child.0.try_wait().map_err(read)? {
            Some(end) => break end,
            None if started.elapsed() < limit => thread::sleep(TRY_EVERY),
            None => {
                drop(child);
                // these name the lock when it waited for another process
                let said = errors.so_far().join("\n");
                let limit = limit.as_secs_f64();
                return Err(format!("{said} (it took over {limit} s and was stopped)"));
            }
        }
    };
    match printed.all().pop() {
        Some(file) if end.success() => Ok(file.into()),
        _ => Err(format!("{} ({end})", errors.all().join("\n"))),
    }
}

/// Killed when dropped, unless it has ended.
struct Stopped(Child);

impl Drop for Stopped {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// What a process says, read by a thread of its own.
struct Lines {
    read: Arc<Mutex<Vec<String>>>,
    /// Closes at the end of all.
    ended: Receiver<()>,
}

impl Lines {
    fn of(from: Option<impl Read + Send + 'static>, each: fn(&str)) -> io::Result<Lines> {
        let read = Arc::new(Mutex::default());
        let (reading, ended) = channel::<()>();
        let lines = Lines {
            read: Arc::clone(&read),
            ended,
        };
        thread::Builder::new().spawn(move || {
            let _reading = reading;
            for line in from
                .into_iter()
                .flat_map(|from| BufReader::new(from).lines())
            {
                let Ok(line) = line else { break };
                each(&line);
                locked(&read).push(line);
            }
        })?;
        Ok(lines)
    }

    fn so_far(&self) -> Vec<String> {
        locked(&self.read).clone()
    }

    /// Of a process that has ended. What it left running may hold its output open.
    fn all(&self) -> Vec<String> {
        let _ = self.ended.recv_timeout(READ_WAIT);
        self.so_far()
    }
}

fn locked(lines: &Mutex<Vec<String>>) -> MutexGuard<'_, Vec<String>> {
    lines.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How a run ends that is made like this.
    fn end_of(thread: thread::Builder, make: impl FnOnce() -> Made + Send + 'static) -> Made {
        let run = Arc::new(Run::default());
        begin(thread, &run, make);
        let (end, _) = run
            .ended
            .wait_timeout_while(run.end(), Duration::from_secs(20), |end| end.is_none())
            .unwrap();
        end.clone().expect("an end")
    }

    #[test]
    fn a_run_ends_however_its_thread_does() {
        let made = || Ok(PathBuf::from("city"));
        assert_eq!(end_of(thread::Builder::new(), made), made());
        let panics = end_of(thread::Builder::new(), || panic!("in a test"));
        assert!(panics.is_err());
        // no machine has room for this one
        let too_large = thread::Builder::new().stack_size(1 << 60);
        assert!(end_of(too_large, made).is_err());
    }
}
