use std::collections::VecDeque;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::Reply;

/// How often one that waits looks whether its client is still there.
const LOOK_EVERY: Duration = Duration::from_millis(250);

/// Places for the calls that a server answers from its memory, first come first served. They read
/// nothing and take no slot of the machine's: only processors, so there is a place for so many.
pub struct Room {
    most: usize,
    /// A wait longer than this is told, once.
    say_after: Duration,
    calls: Mutex<Calls>,
    /// Someone left, or stopped waiting.
    moved: Condvar,
}

#[derive(Default)]
struct Calls {
    /// By number.
    waiting: VecDeque<u64>,
    inside: usize,
    /// How many have ever come: the next one's number.
    came: u64,
}

/// A place in the room, given up when dropped.
pub struct Seat<'a>(&'a Room);

impl Room {
    pub fn new(most: usize, say_after: Duration) -> Room {
        Room {
            most: most.max(1),
            say_after,
            calls: Mutex::default(),
            moved: Condvar::new(),
        }
    }

    /// Waits for a place. None when the client left meanwhile. `said` is given one `Waiting` when
    /// the wait is long.
    pub fn enter(&self, gone: &dyn Fn() -> bool, said: &mut dyn FnMut(Reply)) -> Option<Seat<'_>> {
        let since = Instant::now();
        let waits = Waits::begin(self);
        let mut is_told = false;
        loop {
            if gone() {
                return None;
            }
            let mut calls = self.calls();
            let ahead = calls.ahead_of(waits.number);
            if ahead == 0 && calls.inside < self.most {
                calls.inside += 1;
                // `waits` leaves the line once the lock is free
                return Some(Seat(self));
            }
            let waited = since.elapsed();
            if !is_told && waited >= self.say_after {
                is_told = true;
                drop(calls);
                said(self.waiting(waited, ahead));
                continue;
            }
            let pause = if is_told {
                LOOK_EVERY
            } else {
                LOOK_EVERY.min(self.say_after - waited)
            };
            drop(self.moved.wait_timeout(calls, pause));
        }
    }

    /// How many calls are inside.
    pub fn inside(&self) -> usize {
        self.calls().inside
    }

    fn waiting(&self, waited: Duration, ahead: usize) -> Reply {
        let most = self.most;
        let calls = if most == 1 { "call" } else { "calls" };
        Reply::Waiting {
            seconds: u32::try_from(waited.as_secs()).unwrap_or(u32::MAX),
            ahead,
            why: format!("this server answers at most {most} {calls} from its memory at once"),
        }
    }

    fn calls(&self) -> MutexGuard<'_, Calls> {
        // whole after every line that holds it
        self.calls.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Calls {
    fn ahead_of(&self, number: u64) -> usize {
        let others = self.waiting.iter();
        others.take_while(|other| **other != number).count()
    }
}

/// One that waits, until it is dropped.
struct Waits<'a> {
    room: &'a Room,
    number: u64,
}

impl Waits<'_> {
    fn begin(room: &Room) -> Waits<'_> {
        let mut calls = room.calls();
        let number = calls.came;
        calls.came += 1;
        calls.waiting.push_back(number);
        Waits { room, number }
    }
}

impl Drop for Waits<'_> {
    fn drop(&mut self) {
        self.room.calls().waiting.retain(|one| *one != self.number);
        self.room.moved.notify_all();
    }
}

impl Drop for Seat<'_> {
    fn drop(&mut self) {
        self.0.calls().inside -= 1;
        self.0.moved.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::channel;
    use std::thread;

    use super::*;

    const STAYS: &dyn Fn() -> bool = &|| false;

    fn ahead(reply: Reply) -> usize {
        match reply {
            Reply::Waiting { ahead, .. } => ahead,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn no_more_are_inside_than_there_are_places_and_who_came_first_goes_first() {
        let room = Room::new(2, Duration::ZERO);
        let first = room.enter(STAYS, &mut |_| panic!("no wait"));
        let second = room.enter(STAYS, &mut |_| panic!("no wait"));
        assert_eq!(room.inside(), 2);
        let (tell, told) = channel();
        thread::scope(|scope| {
            // each comes once the one before it is told of its wait
            let waiters = [0, 1].map(|nth| {
                let (room, say) = (&room, tell.clone());
                let waiter = scope.spawn(move || {
                    let mut wait = |reply| say.send((nth, ahead(reply))).unwrap();
                    let seat = room.enter(STAYS, &mut wait);
                    let inside = room.inside();
                    // the order in which they go in
                    say.send((nth, 10)).unwrap();
                    drop(seat);
                    inside
                });
                assert_eq!(told.recv().unwrap(), (nth, nth));
                waiter
            });
            assert_eq!(room.inside(), 2);
            drop(first);
            assert_eq!(told.recv().unwrap(), (0, 10));
            assert_eq!(told.recv().unwrap(), (1, 10));
            assert!(
                waiters
                    .map(|one| one.join().unwrap())
                    .iter()
                    .all(|n| *n <= 2)
            );
        });
        drop(second);
        assert_eq!(room.inside(), 0);
    }

    #[test]
    fn one_that_leaves_while_it_waits_or_inside_frees_its_place() {
        let room = Room::new(1, Duration::ZERO);
        let seat = room.enter(STAYS, &mut |_| ());
        let has_left = AtomicBool::new(false);
        // told of its wait, it leaves
        let left = room.enter(&|| has_left.load(Ordering::Relaxed), &mut |_| {
            has_left.store(true, Ordering::Relaxed);
        });
        assert!(left.is_none());
        assert!(room.calls().waiting.is_empty());
        drop(seat);
        // a wait would be told, and fail
        let next = room.enter(STAYS, &mut |_| panic!("the place is free"));
        assert!(next.is_some());
    }
}
