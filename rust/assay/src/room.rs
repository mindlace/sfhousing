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

/// How many calls have a place now, and how many wait for one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Seats {
    pub inside: usize,
    pub waiting: usize,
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
                // it is the first; `waits` tells the others once the lock is free
                calls.waiting.pop_front();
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

    pub fn counts(&self) -> Seats {
        let calls = self.calls();
        Seats {
            inside: calls.inside,
            waiting: calls.waiting.len(),
        }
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
    use std::cell::Cell;

    use super::*;
    use crate::testing::ends;

    const STAYS: &dyn Fn() -> bool = &|| false;

    /// A client that leaves once it is told of a wait: how many were before it, when it was.
    fn leaves_when_told(room: &Room) -> (Option<Seat<'_>>, Option<usize>) {
        let told = Cell::new(None);
        let seat = room.enter(&|| told.get().is_some(), &mut |reply| match reply {
            Reply::Waiting { ahead, .. } => told.set(Some(ahead)),
            other => panic!("{other:?}"),
        });
        (seat, told.get())
    }

    #[test]
    fn no_more_are_inside_than_there_are_places_and_one_that_leaves_lets_the_next_in() {
        ends(|| {
            let room = Room::new(2, Duration::ZERO);
            let mut seats = [(); 2].map(|()| room.enter(STAYS, &mut |_| panic!("no wait")));
            assert_eq!(room.counts().inside, 2);
            let mut waits = 0;
            let next = room.enter(STAYS, &mut |_| {
                waits += 1;
                assert_eq!(room.counts().inside, 2);
                seats[0] = None;
            });
            assert!(next.is_some());
            assert_eq!((waits, room.counts().inside), (1, 2));
            drop((next, seats));
            assert_eq!(room.counts().inside, 0);
        });
    }

    #[test]
    fn those_that_wait_are_counted_beside_those_inside() {
        ends(|| {
            let room = Room::new(1, Duration::ZERO);
            let mut seat = room.enter(STAYS, &mut |_| ());
            assert_eq!(
                room.counts(),
                Seats {
                    inside: 1,
                    waiting: 0
                }
            );
            let next = room.enter(STAYS, &mut |_| {
                assert_eq!(
                    room.counts(),
                    Seats {
                        inside: 1,
                        waiting: 1
                    }
                );
                seat = None;
            });
            assert!(next.is_some());
            assert_eq!(
                room.counts(),
                Seats {
                    inside: 1,
                    waiting: 0
                }
            );
        });
    }

    #[test]
    fn who_came_first_goes_first_though_a_place_is_free() {
        ends(|| {
            let room = Room::new(1, Duration::ZERO);
            let first = Waits::begin(&room);
            let (second, ahead) = leaves_when_told(&room);
            assert!(second.is_none(), "it went in before the first");
            assert_eq!(ahead, Some(1));
            drop(first);
            assert!(leaves_when_told(&room).0.is_some());
        });
    }

    #[test]
    fn one_that_leaves_while_it_waits_frees_its_place_in_the_line() {
        ends(|| {
            let room = Room::new(1, Duration::ZERO);
            let seat = room.enter(STAYS, &mut |_| ());
            let (left, ahead) = leaves_when_told(&room);
            assert!(left.is_none());
            assert_eq!(ahead, Some(0));
            assert!(room.calls().waiting.is_empty());
            drop(seat);
            // a wait would be told, and fail
            let next = room.enter(STAYS, &mut |_| panic!("the place is free"));
            assert!(next.is_some());
        });
    }
}
