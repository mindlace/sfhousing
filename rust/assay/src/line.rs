use std::collections::VecDeque;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::log::log;
use crate::slots::Held;
use crate::{Reply, Slots};

/// How often the first in line tries the slots. Another server's job that ends tells nobody.
const TRY_EVERY: Duration = Duration::from_millis(20);
/// How often the others look whether their client is still there.
const LOOK_EVERY: Duration = Duration::from_millis(250);
/// A job takes a slot for each so many points: the work on the largest building, of 5.5 million
/// points, takes over 1.3 GB, and six of those at once would not fit.
const POINTS_PER_SLOT: u64 = 1_500_000;

/// How many slots a job that reads so many points takes. The line cuts it to all there are.
pub fn weight_of(points: u64) -> usize {
    usize::try_from(points.div_ceil(POINTS_PER_SLOT).max(1)).unwrap_or(usize::MAX)
}

/// The jobs of this server that wait for slots, first come first served. Across servers it is the
/// same, by the time each job came.
pub struct Line {
    slots: Slots,
    /// A wait longer than this is told, once.
    say_after: Duration,
    jobs: Mutex<Jobs>,
    /// Someone left the line, or freed slots.
    moved: Condvar,
}

#[derive(Default)]
struct Jobs {
    waiting: VecDeque<Waiting>,
    running: usize,
    longest_wait: Duration,
    /// How many have ever come, each part of a job by itself: the next one's number.
    came: u64,
}

struct Waiting {
    number: u64,
    /// By the machine's clock, which other servers share.
    came: Duration,
    since: Instant,
}

/// What a server's line looks like now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Counts {
    pub running: usize,
    pub waiting: usize,
    /// Of all jobs so far, those that still wait too.
    pub longest_wait: Duration,
}

/// Leave to work. Dropping it frees its slots.
pub struct Turn<'a> {
    line: &'a Line,
    /// When its job came, by the machine's clock.
    came: Duration,
    /// None once they are freed.
    held: Option<Held>,
}

impl Line {
    pub fn new(slots: Slots, say_after: Duration) -> Line {
        Line {
            slots,
            say_after,
            jobs: Mutex::default(),
            moved: Condvar::new(),
        }
    }

    /// Waits for `weight` slots, or for all when there are fewer. None when the client left
    /// meanwhile. `said` is given one `Waiting` when the wait is long.
    pub fn wait(
        &self,
        weight: usize,
        gone: &dyn Fn() -> bool,
        said: &mut dyn FnMut(Reply),
    ) -> Option<Turn<'_>> {
        self.wait_from(None, weight, gone, said)
    }

    /// As `wait`, for the next part of a job that has slots, which are freed first: a job that waited
    /// with slots in its hand could wait for one that waits for them. It has the place of its first
    /// part, before all that came after it.
    pub fn again(
        &self,
        turn: Turn,
        weight: usize,
        gone: &dyn Fn() -> bool,
        said: &mut dyn FnMut(Reply),
    ) -> Option<Turn<'_>> {
        let came = turn.came;
        drop(turn);
        self.wait_from(Some(came), weight, gone, said)
    }

    fn wait_from(
        &self,
        came: Option<Duration>,
        weight: usize,
        gone: &dyn Fn() -> bool,
        said: &mut dyn FnMut(Reply),
    ) -> Option<Turn<'_>> {
        let weight = weight.clamp(1, self.slots.count());
        let place = Place::take(self, came);
        // after `place`, so that what was gathered is free before the next one is first
        let mut gathering = None;
        let (mut is_told, mut is_failing) = (false, false);
        loop {
            if gone() {
                return None;
            }
            let ahead = place.ahead();
            if ahead > 0 {
                // the next part of an earlier job came before this one, and needs what it gathered
                gathering = None;
            } else {
                match self.slots.try_take(&mut gathering, weight, place.came) {
                    Ok(None) => {}
                    Ok(Some(held)) => {
                        let turn = Turn {
                            line: self,
                            came: place.came,
                            held: Some(held),
                        };
                        // the next is told of before `gathering` lets others gather
                        place.end(true);
                        return Some(turn);
                    }
                    Err(why) if !is_failing => {
                        log(format!("the slots cannot be held, trying on: {why}"));
                        is_failing = true;
                    }
                    Err(_) => {}
                }
            }
            let waited = place.since.elapsed();
            if !is_told && waited >= self.say_after {
                is_told = true;
                said(self.waiting(waited, ahead));
            }
            let mut pause = if ahead == 0 { TRY_EVERY } else { LOOK_EVERY };
            if !is_told {
                pause = pause.min(self.say_after - waited);
            }
            let jobs = self.jobs();
            // it may have moved since the look above
            if jobs.ahead_of(place.number) == ahead {
                drop(self.moved.wait_timeout(jobs, pause));
            }
        }
    }

    pub fn counts(&self) -> Counts {
        let jobs = self.jobs();
        let now = jobs.waiting.front().map(|first| first.since.elapsed());
        Counts {
            running: jobs.running,
            waiting: jobs.waiting.len(),
            longest_wait: jobs.longest_wait.max(now.unwrap_or_default()),
        }
    }

    fn waiting(&self, waited: Duration, ahead: usize) -> Reply {
        let count = self.slots.count();
        let jobs = if count == 1 { "job" } else { "jobs" };
        Reply::Waiting {
            seconds: u32::try_from(waited.as_secs()).unwrap_or(u32::MAX),
            ahead,
            why: format!("this machine runs at most {count} {jobs} at once"),
        }
    }

    fn jobs(&self) -> MutexGuard<'_, Jobs> {
        // whole after every line that holds it
        self.jobs.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Jobs {
    fn ahead_of(&self, number: u64) -> usize {
        self.waiting
            .iter()
            .take_while(|other| other.number != number)
            .count()
    }
}

/// A job's place in the line, given up when dropped.
struct Place<'a> {
    line: &'a Line,
    number: u64,
    came: Duration,
    since: Instant,
}

impl Place<'_> {
    /// At the end of the line, or where one that came at that time stands in it.
    fn take(line: &Line, came: Option<Duration>) -> Place<'_> {
        let mut jobs = line.jobs();
        let (number, since) = (jobs.came, Instant::now());
        // with the lock held, so that the times go up along the line
        let came = came.unwrap_or_else(|| UNIX_EPOCH.elapsed().unwrap_or_default());
        let at = jobs.waiting.partition_point(|other| other.came <= came);
        jobs.came += 1;
        jobs.waiting.insert(
            at,
            Waiting {
                number,
                came,
                since,
            },
        );
        drop(jobs);
        // from here on whatever fails takes the job out of the line again
        let place = Place {
            line,
            number,
            came,
            since,
        };
        let jobs = line.jobs();
        if jobs.ahead_of(number) == 0 {
            line.slots.tell(Some(came));
        }
        drop(jobs);
        // whoever was first may be no more
        line.moved.notify_all();
        place
    }

    fn ahead(&self) -> usize {
        self.line.jobs().ahead_of(self.number)
    }

    /// Leaves the line, to work or not.
    fn end(&self, runs: bool) {
        let mut jobs = self.line.jobs();
        let ahead = jobs.ahead_of(self.number);
        if jobs.waiting.remove(ahead).is_none() {
            return;
        }
        jobs.longest_wait = jobs.longest_wait.max(self.since.elapsed());
        jobs.running += usize::from(runs);
        if ahead == 0 {
            self.line
                .slots
                .tell(jobs.waiting.front().map(|next| next.came));
        }
        drop(jobs);
        self.line.moved.notify_all();
    }
}

impl Drop for Place<'_> {
    fn drop(&mut self) {
        self.end(false);
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        drop(self.held.take());
        self.line.jobs().running -= 1;
        self.line.moved.notify_all();
    }
}
