use std::fs::{self, File, TryLockError};
use std::io;
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, UNIX_EPOCH};

use crate::log::log;
use crate::{Error, Result};

/// The most jobs at once on the machine, for all servers together: a file a slot, `0` and on, held
/// by its lock. The locks of a server that dies are free at once.
///
/// Whoever gathers slots holds `gather` until it has all it needs, so that two servers never hold a
/// part each and wait for the other's. Who may gather goes by the time its job came: each server
/// tells, in a file of `line/` that it holds, when the first job in its line came.
pub struct Slots {
    folder: PathBuf,
    count: usize,
    line: PathBuf,
    /// This server's file in `line/`.
    place: PathBuf,
    told: File,
}

/// Slots being gathered: freed when dropped.
pub(crate) struct Gathering {
    gather: File,
    held: Held,
}

/// Slots held: freed when dropped.
pub(crate) struct Held(Vec<(usize, File)>);

impl Drop for Held {
    fn drop(&mut self) {
        // Closing them would do, but for a process being started at this moment: it has them open
        // until its program begins.
        for (_, slot) in &self.0 {
            let _ = slot.unlock();
        }
    }
}

impl Drop for Gathering {
    fn drop(&mut self) {
        let _ = self.gather.unlock();
    }
}

/// The digits of a time in `line/`.
const DIGITS: usize = 20;

impl Slots {
    /// Slots 0 to `count` - 1 in the folder, which is made. A server of its own from here on.
    pub fn open(folder: &Path, count: usize) -> Result<Slots> {
        static OPENED: AtomicU64 = AtomicU64::new(0);
        let line = folder.join("line");
        fs::create_dir_all(&line).map_err(Error::at(&line))?;
        clear_dead(&line);
        // a name no server had before, even one with this one's id
        let since = UNIX_EPOCH.elapsed().unwrap_or_default().as_nanos();
        let nth = OPENED.fetch_add(1, Ordering::Relaxed);
        let name = format!("{}-{since}-{nth}", process::id());
        // locked before it has its name: to others one with no lock is a dead server's
        let part = folder.join(format!("{name}.new"));
        let place = line.join(name);
        let told = File::create_new(&part).map_err(Error::at(&part))?;
        told.try_lock()
            .map_err(|why| Error::at(&part)(why.into()))?;
        fs::rename(&part, &place).map_err(Error::at(&place))?;
        Ok(Slots {
            folder: folder.to_owned(),
            count: count.max(1),
            line,
            place,
            told,
        })
    }

    pub fn count(&self) -> usize {
        self.count
    }

    /// Tells the other servers when this one's first waiting job came; None when there is none.
    pub(crate) fn tell(&self, first: Option<Duration>) {
        let since = first.map_or(0, |came| came.as_nanos());
        if let Err(why) = self
            .told
            .write_all_at(format!("{since:0DIGITS$}").as_bytes(), 0)
        {
            log(format!("{}: {why}", self.place.display()));
            // A full disk still lets a file be cut. Without a time in it nobody waits for this
            // server, where one that is left from before would hold up all the others.
            let _ = self.told.set_len(0);
        }
    }

    /// Takes what is free, up to `wanted`, for the job that came then, and keeps it in `gathering`.
    /// The slots once there are enough. Nothing is taken while another server's job came earlier.
    pub(crate) fn try_take(
        &self,
        gathering: &mut Option<Gathering>,
        wanted: usize,
        came: Duration,
    ) -> io::Result<Option<Held>> {
        if gathering.is_none() {
            if self.is_behind(came) {
                return Ok(None);
            }
            *gathering = try_hold(&self.folder.join("gather"))?.map(|gather| Gathering {
                gather,
                held: Held(Vec::new()),
            });
        }
        let Some(Gathering { held, .. }) = gathering else {
            return Ok(None);
        };
        for slot in 0..self.count {
            if held.0.len() == wanted {
                break;
            }
            // held here already, which another look at the file would not tell from another's
            if held.0.iter().any(|(own, _)| *own == slot) {
                continue;
            }
            if let Some(file) = try_hold(&self.folder.join(slot.to_string()))? {
                held.0.push((slot, file));
            }
        }
        if held.0.len() < wanted {
            return Ok(None);
        }
        Ok(Some(Held(std::mem::take(&mut held.0))))
    }

    /// Whether a job that waits in another server came before this one.
    fn is_behind(&self, came: Duration) -> bool {
        let own = (came.as_nanos(), self.place.as_path());
        files_in(&self.line).into_iter().any(|place| {
            // one that is written at this moment is read in full at the next look
            let since = fs::read_to_string(&place)
                .ok()
                .filter(|text| text.len() == DIGITS)
                .and_then(|text| text.parse::<u128>().ok());
            since.is_some_and(|since| since > 0 && (since, place.as_path()) < own)
                && place != self.place
                && !clear_if_dead(&place)
        })
    }
}

impl Drop for Slots {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.place);
    }
}

/// The file's lock, unless somebody has it. The file is made when it is missing.
fn try_hold(path: &Path) -> io::Result<Option<File>> {
    let open = || File::options().create(true).append(true).open(path);
    let file = open().or_else(|why| match (why.kind(), path.parent()) {
        (io::ErrorKind::NotFound, Some(folder)) => {
            fs::create_dir_all(folder)?;
            open()
        }
        _ => Err(why),
    })?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(why)) => Err(why),
    }
}

fn files_in(folder: &Path) -> Vec<PathBuf> {
    fs::read_dir(folder).map_or(Vec::new(), |entries| {
        entries
            .filter_map(|entry| Some(entry.ok()?.path()))
            .collect()
    })
}

/// Removes the places of servers that were killed.
fn clear_dead(line: &Path) {
    for place in files_in(line) {
        clear_if_dead(&place);
    }
}

/// Removes the place when no server holds it, and tells whether it is gone.
fn clear_if_dead(place: &Path) -> bool {
    match File::open(place).map(|file| file.try_lock_shared()) {
        Ok(Ok(())) => fs::remove_file(place).is_ok(),
        Ok(Err(_)) => false,
        Err(_) => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_servers_never_hold_a_part_each() {
        let folder = tempfile::tempdir().unwrap();
        let [first, second, third] = [(); 3].map(|()| Slots::open(folder.path(), 3).unwrap());
        let since = Duration::from_secs;
        let mut parts = [None, None, None];
        let small = first.try_take(&mut parts[0], 1, since(1)).unwrap();
        parts[0] = None;
        assert!(small.is_some());
        // two of the three are held for a job that needs all
        assert!(
            second
                .try_take(&mut parts[1], 3, since(5))
                .unwrap()
                .is_none()
        );
        assert_eq!(parts[1].as_ref().unwrap().held.0.len(), 2);
        // one that came before it, in a server that told of it a moment too late
        third.tell(Some(since(3)));
        assert!(
            third
                .try_take(&mut parts[2], 3, since(3))
                .unwrap()
                .is_none()
        );
        assert!(parts[2].is_none());
        drop(small);
        assert!(
            third
                .try_take(&mut parts[2], 3, since(3))
                .unwrap()
                .is_none()
        );
        let all = second.try_take(&mut parts[1], 3, since(5)).unwrap();
        assert!(all.is_some());
        parts[1] = None;
        drop(all);
        assert!(
            third
                .try_take(&mut parts[2], 3, since(3))
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn the_place_of_a_killed_server_holds_up_nobody() {
        let folder = tempfile::tempdir().unwrap();
        let slots = Slots::open(folder.path(), 1).unwrap();
        // as it was left: with a time and no lock
        let dead = folder.path().join("line/1-1-0");
        fs::write(&dead, format!("{:0DIGITS$}", 1)).unwrap();
        let held = slots
            .try_take(&mut None, 1, Duration::from_secs(1))
            .unwrap();
        assert!(held.is_some());
        assert!(!dead.exists());
    }
}
