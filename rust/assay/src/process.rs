//! Processes that the server starts, and what they take.

use std::io;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

/// Starts the command, one at a time in this program. Where pipes cannot be made closed to other
/// programs in one step (macOS), a process started at the same moment would get this one's pipes
/// too, and its end would go unseen while the other lives.
pub fn spawn(command: &mut Command) -> io::Result<Child> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _alone = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    command.spawn()
}

/// What a process takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Taken {
    /// The memory it has in the machine's.
    pub bytes: u64,
    /// The processor time it has used since it started, all its threads together.
    pub processor_time: Duration,
}

/// What each of the processes takes, by `ps`; those that have ended are left out. None when it
/// cannot be told.
pub fn taken(pids: &[u32]) -> Option<Vec<Taken>> {
    let pids: Vec<String> = pids.iter().map(u32::to_string).collect();
    let mut ps = Command::new("ps");
    ps.args(["-o", "rss=,time=", "-p", &pids.join(",")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let said = spawn(&mut ps).ok()?.wait_with_output().ok()?.stdout;
    str::from_utf8(&said).ok()?.lines().map(read_line).collect()
}

/// `  3776   0:00.01`
fn read_line(line: &str) -> Option<Taken> {
    let (kib, time) = line.trim().split_once(char::is_whitespace)?;
    Some(Taken {
        bytes: kib.parse::<u64>().ok()? * 1024,
        processor_time: read_time(time.trim())?,
    })
}

/// `minutes:seconds.hundredths` on macOS, `days-hours:minutes:seconds` on Linux, without the days
/// when there are none.
fn read_time(time: &str) -> Option<Duration> {
    let (days, time) = time.split_once('-').unwrap_or(("0", time));
    let mut seconds = 0.0;
    for part in time.split(':') {
        seconds = seconds * 60.0 + part.parse::<f64>().ok()?;
    }
    let days: f64 = days.parse().ok()?;
    Duration::try_from_secs_f64(days * 86_400.0 + seconds).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_times_of_both_systems_are_read() {
        for (text, seconds) in [
            ("0:00.01", 0.01),
            ("234:54.62", 14_094.62),
            ("00:00:29", 29.0),
            ("01:02:03", 3_723.0),
            ("2-01:02:03", 176_523.0),
        ] {
            let read = read_time(text).unwrap().as_secs_f64();
            assert!((read - seconds).abs() < 1e-6, "{text}: {read}");
        }
        assert_eq!(read_time("-"), None);
    }

    #[test]
    fn ps_tells_what_this_process_takes() {
        let own = std::process::id();
        let [taken] = taken(&[own]).unwrap()[..] else {
            panic!("one process")
        };
        assert!(taken.bytes > 100_000, "{taken:?}");
        // one that has ended is left out
        let mut ended = spawn(&mut Command::new("true")).unwrap();
        ended.wait().unwrap();
        assert_eq!(super::taken(&[own, ended.id()]).unwrap().len(), 1);
    }
}
