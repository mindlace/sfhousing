//! Where a job's time went, for the server's log.

use std::fmt;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// Waiting for slots.
    Line,
    /// Waiting for a free Node worker, or for a new one to start.
    WorkerWait,
    Worker,
    /// Reading the points, or waiting for another job that reads the same.
    Points,
    Measuring,
    /// The picture, and writing it.
    Drawing,
}

const NAMES: [&str; 6] = [
    "line",
    "worker wait",
    "worker",
    "points",
    "measuring",
    "drawing",
];

/// What one job spent on each stage. Two stages may go on at once, and some of a job is in none.
#[derive(Debug, Default)]
pub struct Times(Mutex<[Duration; NAMES.len()]>);

impl Times {
    /// Runs the work, whose time is the stage's.
    pub fn of<T>(&self, stage: Stage, work: impl FnOnce() -> T) -> T {
        let started = Instant::now();
        let done = work();
        self.add(stage, started.elapsed());
        done
    }

    pub fn add(&self, stage: Stage, spent: Duration) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)[stage as usize] += spent;
    }
}

/// `line 0.00, worker wait 0.00, worker 0.13, ...`, in seconds.
impl fmt::Display for Times {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let spent = *self.0.lock().unwrap_or_else(PoisonError::into_inner);
        for (at, (name, spent)) in NAMES.iter().zip(spent).enumerate() {
            let comma = if at > 0 { ", " } else { "" };
            write!(f, "{comma}{name} {:.2}", spent.as_secs_f64())?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_times_of_a_stage_add_up_and_every_stage_is_told() {
        let times = Times::default();
        times.add(Stage::Worker, Duration::from_millis(120));
        times.add(Stage::Worker, Duration::from_millis(30));
        times.add(Stage::Drawing, Duration::from_secs(2));
        assert_eq!(times.of(Stage::Points, || 7), 7);
        assert_eq!(
            times.to_string(),
            "line 0.00, worker wait 0.00, worker 0.15, points 0.00, measuring 0.00, drawing 2.00"
        );
    }
}
