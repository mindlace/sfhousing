use std::ffi::OsString;
use std::fmt;
use std::io;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::sync::{Condvar, Mutex, MutexGuard, Once, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use rustix::process::{Pid, Signal, kill_process};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::log::log;
use crate::process::{Taken, spawn, taken};
use crate::{Ask, read_frame, write_frame};

/// The code a worker ends with after a trap of the mesh library, once it has answered that ask: it
/// has not begun another. pipeline/assayer/worker.ts has it.
const TRAPPED: i32 = 70;
/// How long a worker that has closed its output may take to end.
const END_WAIT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone)]
pub struct WorkerLimits {
    /// The most workers at once.
    pub workers: usize,
    /// How much processor time an ask may take. The slowest sound file takes 24 s of it alone and
    /// 37 s on a busy machine; a loop without an end uses it up wherever it runs.
    pub processor_time: Duration,
    /// How long an ask may take by the clock, for one that waits without an end.
    pub time: Duration,
    /// The memory a worker may have while it is busy.
    pub bytes: u64,
    /// A worker that has more after its answer is replaced before the next ask.
    pub soft_bytes: u64,
    /// One that has this much is replaced already before an ask that needs room.
    pub roomy_bytes: u64,
    /// How often a busy worker is looked at.
    pub look_every: Duration,
}

impl Default for WorkerLimits {
    fn default() -> WorkerLimits {
        WorkerLimits {
            workers: 3,
            processor_time: Duration::from_secs(60),
            time: Duration::from_secs(180),
            bytes: 1_000_000_000,
            soft_bytes: 900_000_000,
            roomy_bytes: 800_000_000,
            look_every: Duration::from_secs(1),
        }
    }
}

/// Why a worker gave no answer.
#[derive(Debug)]
pub enum WorkerError {
    /// It was asked wrongly, or the work cannot be done; the exit code for the client.
    Refused { message: String, code: i32 },
    /// It was stopped: `work` took over `limit`.
    TooLong { work: &'static str, limit: String },
    /// It was stopped: its memory passed `limit`.
    TooLarge { work: &'static str, limit: String },
    /// It ended by itself, or could not start.
    Died(String),
}

impl fmt::Display for WorkerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            WorkerError::Refused { message, .. } => f.write_str(message),
            WorkerError::TooLong { work, limit } => {
                write!(f, "{work} took over {limit} and was stopped")
            }
            WorkerError::TooLarge { work, limit } => {
                write!(f, "{work} passed {limit} and was stopped")
            }
            WorkerError::Died(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for WorkerError {}

/// Node processes that each answer one ask after another. They are started when they are needed,
/// and end with this.
pub struct Workers {
    command: Vec<OsString>,
    folder: PathBuf,
    limits: WorkerLimits,
    pool: Mutex<Pool>,
    /// A worker is free, or there is room for a new one.
    freed: Condvar,
}

#[derive(Default)]
struct Pool {
    /// The one that worked last comes last, and is taken first.
    idle: Vec<Worker>,
    /// Those that are starting, busy or idle.
    count: usize,
    pids: Vec<u32>,
}

struct Worker {
    child: Child,
    input: ChildStdin,
    output: ChildStdout,
    /// How many asks it has had.
    asked: u64,
    /// The memory it had after the last.
    rss_bytes: u64,
}

#[derive(Serialize)]
struct AskFrame<'a> {
    id: u64,
    ask: &'a Ask,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnswerFrame {
    id: u64,
    answer: Option<Value>,
    refused: Option<Refusal>,
    rss_bytes: u64,
}

#[derive(Deserialize)]
struct Refusal {
    message: String,
    code: i32,
}

impl Workers {
    /// `command` starts a worker in `folder`.
    pub fn new(command: Vec<OsString>, folder: PathBuf, limits: WorkerLimits) -> Workers {
        Workers {
            command,
            folder,
            limits,
            pool: Mutex::default(),
            freed: Condvar::new(),
        }
    }

    /// A worker's answer to the ask and the data beside it. Waits for a free worker when all are
    /// busy. One that passes a limit is stopped, and only this ask fails by it.
    pub fn ask<T: DeserializeOwned>(&self, ask: &Ask) -> Result<(T, Vec<u8>), WorkerError> {
        let mut waited = Duration::ZERO;
        self.ask_after(ask, &mut waited)
    }

    /// The same, and adds to `waited` how long it was until a worker had the ask.
    pub fn ask_after<T: DeserializeOwned>(
        &self,
        ask: &Ask,
        waited: &mut Duration,
    ) -> Result<(T, Vec<u8>), WorkerError> {
        loop {
            let came = Instant::now();
            let taken = self.take(ask.needs_room());
            *waited += came.elapsed();
            let mut taken = taken?;
            let has_worked = taken.worker().asked > 0;
            let (stopped, given) = self.watched(taken.worker(), ask);
            let (answer, data) = match given {
                Ok(given) => given,
                Err(why) => {
                    if let Some(stopped) = stopped {
                        return Err(stopped);
                    }
                    let work = ask.work();
                    if !matches!(
                        why.kind(),
                        io::ErrorKind::UnexpectedEof | io::ErrorKind::BrokenPipe
                    ) {
                        // It lives, and would wait for its next ask: dropping it ends it.
                        return Err(WorkerError::Died(format!(
                            "the worker's answer to {work} cannot be read: {why}"
                        )));
                    }
                    let end = taken.end();
                    if has_worked && end.and_then(|end| end.code()) == Some(TRAPPED) {
                        // it ended because of the ask before, and did nothing for this one
                        continue;
                    }
                    let end = end.map_or(why.to_string(), |end| end.to_string());
                    return Err(WorkerError::Died(format!(
                        "the worker ended during {work} ({end})"
                    )));
                }
            };
            taken.worker().rss_bytes = answer.rss_bytes;
            if stopped.is_none() && answer.rss_bytes < self.limits.soft_bytes {
                taken.keep();
            }
            if let Some(Refusal { message, code }) = answer.refused {
                return Err(WorkerError::Refused { message, code });
            }
            let answer = serde_json::from_value(answer.answer.unwrap_or_default());
            return match answer {
                Ok(answer) => Ok((answer, data)),
                Err(why) => Err(WorkerError::Died(format!(
                    "the worker's answer to {} cannot be read: {why}",
                    ask.work()
                ))),
            };
        }
    }

    /// The ids of the processes.
    pub fn pids(&self) -> Vec<u32> {
        self.pool().pids.clone()
    }

    /// Ends the workers that have nothing to do. Those that are busy end when their ask does.
    pub(crate) fn end_idle(&self) {
        let idle = std::mem::take(&mut self.pool().idle);
        for worker in idle {
            Lent::new(self, worker);
        }
    }

    fn take(&self, needs_room: bool) -> Result<Lent<'_>, WorkerError> {
        let mut pool = self.pool();
        loop {
            while let Some(worker) = pool.idle.pop() {
                let mut lent = Lent::new(self, worker);
                let has_room = !needs_room || lent.worker().rss_bytes < self.limits.roomy_bytes;
                if has_room && matches!(lent.worker().child.try_wait(), Ok(None)) {
                    return Ok(lent);
                }
                // it ended while it had nothing to do, or ends now; to drop it takes the pool
                drop(pool);
                drop(lent);
                pool = self.pool();
            }
            if pool.count < self.limits.workers {
                pool.count += 1;
                drop(pool);
                return self.start();
            }
            pool = self
                .freed
                .wait(pool)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }

    /// Starts a worker, which is counted already.
    fn start(&self) -> Result<Lent<'_>, WorkerError> {
        let [program, words @ ..] = self.command.as_slice() else {
            unreachable!("a command has a program")
        };
        let mut command = Command::new(program);
        command
            .args(words)
            .current_dir(&self.folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        let mut child = spawn(&mut command).map_err(|why| {
            self.pool().count -= 1;
            self.freed.notify_one();
            WorkerError::Died(format!("{} does not start: {why}", program.display()))
        })?;
        self.pool().pids.push(child.id());
        let (input, output) = (child.stdin.take(), child.stdout.take());
        Ok(Lent::new(
            self,
            Worker {
                child,
                input: input.expect("it is piped"),
                output: output.expect("it is piped"),
                asked: 0,
                rss_bytes: 0,
            },
        ))
    }

    /// Asks the worker while another thread looks at what it takes, and stops it at a limit: the
    /// reading of its answer ends with it.
    fn watched(
        &self,
        worker: &mut Worker,
        ask: &Ask,
    ) -> (Option<WorkerError>, io::Result<(AnswerFrame, Vec<u8>)>) {
        worker.asked += 1;
        let id = worker.asked;
        // stays this process's until the thread has ended: it is waited for after that
        let pid = Pid::from_child(&worker.child);
        let (working, is_done) = channel::<()>();
        thread::scope(|scope| {
            let watching = scope.spawn(move || {
                let over = self.limits.watch(pid, &is_done)?;
                let _ = kill_process(pid, Signal::KILL);
                Some(over.told(ask.work(), &self.limits))
            });
            let given = write_frame(&mut worker.input, &AskFrame { id, ask }, &[])
                .and_then(|()| read_frame::<AnswerFrame>(&mut worker.output))
                .and_then(|given| given.ok_or_else(|| io::ErrorKind::UnexpectedEof.into()))
                .and_then(|given| match given.0.id == id {
                    true => Ok(given),
                    false => Err(io::Error::other("it answered another ask")),
                });
            drop(working);
            (watching.join().unwrap_or_default(), given)
        })
    }

    fn pool(&self) -> MutexGuard<'_, Pool> {
        // whole after every line that holds it
        self.pool.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Workers {
    fn drop(&mut self) {
        self.end_idle();
    }
}

/// Which limit a worker passed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Over {
    ProcessorTime,
    Time,
    Memory,
}

impl Over {
    fn told(self, work: &'static str, limits: &WorkerLimits) -> WorkerError {
        let seconds = |time: Duration| format!("{} s", time.as_secs_f64());
        let limit = match self {
            Over::ProcessorTime => format!("{} of processor time", seconds(limits.processor_time)),
            Over::Time => seconds(limits.time),
            Over::Memory => {
                let limit = megabytes(limits.bytes);
                return WorkerError::TooLarge { work, limit };
            }
        };
        WorkerError::TooLong { work, limit }
    }
}

fn megabytes(bytes: u64) -> String {
    match bytes / 1_000_000 {
        whole if whole >= 1000 && whole % 1000 == 0 => format!("{} GB", whole / 1000),
        whole => format!("{whole} MB"),
    }
}

impl WorkerLimits {
    /// Looks at the process until `is_done` closes, or until it is over a limit.
    fn watch(&self, pid: Pid, is_done: &Receiver<()>) -> Option<Over> {
        let started = Instant::now();
        let mut used_before = None;
        loop {
            let left = self.time.saturating_sub(started.elapsed());
            let ended = is_done.recv_timeout(self.look_every.min(left));
            if ended != Err(RecvTimeoutError::Timeout) {
                return None;
            }
            let passed = started.elapsed();
            let id = pid.as_raw_nonzero().get().unsigned_abs();
            let now = taken(&[id]);
            if now.is_none() {
                static TOLD: Once = Once::new();
                TOLD.call_once(|| {
                    log("`ps` does not tell what a worker takes: only the time by the clock is limited");
                });
            }
            if let Some(now) = now.and_then(|found| found.first().copied()) {
                // What it had used before the ask is not known: most asks end before the first look
                // and cost no look at all. It can have used no more than the time since, on one
                // processor, so the ask is charged a look's time at most that it did not use.
                let before = *used_before.get_or_insert(now.processor_time.saturating_sub(passed));
                // one that has just died may be told with less than before
                let used = now.processor_time.saturating_sub(before);
                if let Some(over) = self.passed(now, used) {
                    return Some(over);
                }
            }
            if passed >= self.time {
                return Some(Over::Time);
            }
        }
    }

    fn passed(&self, now: Taken, used: Duration) -> Option<Over> {
        if now.bytes > self.bytes {
            Some(Over::Memory)
        } else if used > self.processor_time {
            Some(Over::ProcessorTime)
        } else {
            None
        }
    }
}

/// A worker out of the pool. It is ended when this is dropped, unless it is kept.
struct Lent<'a> {
    workers: &'a Workers,
    worker: Option<Worker>,
}

impl<'a> Lent<'a> {
    fn new(workers: &'a Workers, worker: Worker) -> Lent<'a> {
        Lent {
            workers,
            worker: Some(worker),
        }
    }

    fn worker(&mut self) -> &mut Worker {
        self.worker
            .as_mut()
            .expect("it is given back only at the end")
    }

    /// Back to the others, for the next ask.
    fn keep(mut self) {
        if let Some(worker) = self.worker.take() {
            self.workers.pool().idle.push(worker);
            self.workers.freed.notify_one();
        }
    }

    /// How it ended. It has closed its output, as one that ends does; one that lives on is killed.
    fn end(&mut self) -> Option<ExitStatus> {
        let child = &mut self.worker().child;
        let closed = Instant::now();
        while closed.elapsed() < END_WAIT {
            match child.try_wait() {
                Ok(None) => thread::sleep(Duration::from_millis(2)),
                end => return end.ok().flatten(),
            }
        }
        let _ = child.kill();
        child.wait().ok()
    }
}

impl Drop for Lent<'_> {
    fn drop(&mut self) {
        let Some(mut worker) = self.worker.take() else {
            return;
        };
        let _ = worker.child.kill();
        let _ = worker.child.wait();
        let mut pool = self.workers.pool();
        pool.count -= 1;
        pool.pids.retain(|pid| *pid != worker.child.id());
        drop(pool);
        self.workers.freed.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_time_limit_counts_what_the_worker_used_itself() {
        let limits = WorkerLimits::default();
        let took = |seconds: u64, bytes: u64| {
            let used = Duration::from_secs(seconds);
            let now = Taken {
                bytes,
                processor_time: used,
            };
            limits.passed(now, used)
        };
        assert_eq!(took(60, 1_000_000_000), None);
        assert_eq!(took(61, 0), Some(Over::ProcessorTime));
        assert_eq!(took(0, 1_000_000_001), Some(Over::Memory));
    }

    #[test]
    fn an_error_says_which_limit_it_was() {
        let limits = WorkerLimits::default();
        let told = |over: Over| over.told("the mesh check", &limits).to_string();
        assert_eq!(
            [Over::ProcessorTime, Over::Time, Over::Memory].map(told),
            [
                "the mesh check took over 60 s of processor time and was stopped",
                "the mesh check took over 180 s and was stopped",
                "the mesh check passed 1 GB and was stopped"
            ]
        );
    }
}
