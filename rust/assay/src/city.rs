use std::ffi::OsString;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use crate::process::spawn;
use crate::{Error, Reply, Result};

const READING: &str = "reading the city, once for these sources (about a minute)";
/// How often one that waits looks whether its client is still there.
const LOOK_EVERY: Duration = Duration::from_millis(250);

/// The city's tables, which the workers read. A process of its own makes them when they are
/// missing, before the first worker starts and outside the slots and the workers' limits: it takes
/// about 5 GB. The lock in `openCity` (pipeline/steps/towers-building.ts) keeps two servers from
/// making the same.
pub struct City {
    /// Prints the path of the tables' file once it is there.
    command: Vec<OsString>,
    folder: PathBuf,
    say_after: Duration,
    /// The last run of the command, or the one going on.
    run: Mutex<Option<Arc<Run>>>,
}

/// One run of the command, and how it ended.
#[derive(Default)]
struct Run {
    end: Mutex<Option<std::result::Result<PathBuf, String>>>,
    ended: Condvar,
}

impl Run {
    fn end(&self) -> MutexGuard<'_, Option<std::result::Result<PathBuf, String>>> {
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
    /// `command` is run in `folder`.
    pub fn new(command: Vec<OsString>, folder: PathBuf, say_after: Duration) -> City {
        City {
            command,
            folder,
            say_after,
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
        let finish = {
            let run = Arc::clone(&run);
            move |end| {
                *run.end() = Some(end);
                run.ended.notify_all();
            }
        };
        let (command, folder) = (self.command.clone(), self.folder.clone());
        thread::spawn(move || finish(make(&command, folder)));
        run
    }
}

/// Runs the command and gives the last line it prints, or what it says of its failure.
fn make(command: &[OsString], folder: PathBuf) -> std::result::Result<PathBuf, String> {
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
    let mut child = spawn(&mut making).map_err(|why| format!("{}: {why}", program.display()))?;
    let (output, errors) = (child.stdout.take(), child.stderr.take());
    // its errors go into the log as they come
    let said = thread::spawn(move || {
        let mut said = Vec::new();
        for line in errors
            .into_iter()
            .flat_map(|from| BufReader::new(from).lines())
        {
            let Ok(line) = line else { break };
            eprintln!("{line}");
            said.push(line);
        }
        said
    });
    let last = output
        .into_iter()
        .flat_map(|from| BufReader::new(from).lines().map_while(std::io::Result::ok))
        .last();
    let end = child.wait().map_err(|why| why.to_string())?;
    let said = said.join().unwrap_or_default();
    match last {
        Some(file) if end.success() => Ok(file.into()),
        _ => Err(format!("{} ({end})", said.join("\n"))),
    }
}
