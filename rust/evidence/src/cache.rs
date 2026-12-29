//! What was read of the buildings, kept in memory for whoever asks next.

use std::any::Any;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use sfh_measure::{Cloud, Frame, Ground, Points};

use crate::Result;

/// A kind of thing that `EvidenceCache` keeps.
pub trait Evidence: Send + Sync + 'static {
    /// What tells one of this kind from another.
    type Key: Clone + PartialEq + Send + 'static;

    /// What it takes in memory.
    fn bytes(&self) -> usize;
}

/// Which points: the building's, of its footprint joined with those it replaces, in one frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PointsKey {
    pub bid: String,
    pub replaces: Vec<String>,
    /// The origin and the angle, as the bits of their numbers.
    pub frame: [u64; 3],
}

impl PointsKey {
    pub fn new(bid: &str, replaces: &[String], frame: &Frame) -> PointsKey {
        let [x, y] = frame.origin;
        PointsKey {
            bid: bid.to_owned(),
            replaces: replaces.to_vec(),
            frame: [x, y, frame.angle_deg].map(f64::to_bits),
        }
    }
}

impl Evidence for Points {
    type Key = PointsKey;

    fn bytes(&self) -> usize {
        Points::bytes(self)
    }
}

/// Which cloud: of which points, made with which outlines of a model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloudKey {
    pub points: PointsKey,
    /// Each ring's length, then its corners as the bits of their numbers.
    outlines: Vec<u64>,
}

impl CloudKey {
    pub fn new(points: &PointsKey, outlines: &[Ground]) -> CloudKey {
        let mut told = Vec::new();
        for ground in outlines {
            for ring in ground.rings() {
                told.push(ring.len() as u64);
                told.extend(ring.as_flattened().iter().map(|along| along.to_bits()));
            }
        }
        CloudKey {
            points: points.clone(),
            outlines: told,
        }
    }
}

impl Evidence for Cloud {
    type Key = CloudKey;

    fn bytes(&self) -> usize {
        Cloud::bytes(self)
    }
}

/// Evidence of every kind under one limit, the least recently asked for out first. What a job still
/// holds stays whole when it goes from here.
pub struct EvidenceCache {
    limit_bytes: usize,
    /// The least recently asked for first. A few hundred at most, so they are looked through.
    entries: Mutex<Vec<Entry>>,
}

struct Entry {
    /// An `Evidence::Key`, and a `Making` of its kind.
    key: Box<dyn Any + Send>,
    making: Arc<dyn Any + Send + Sync>,
    /// None while it is being made.
    bytes: Option<usize>,
}

/// Whoever comes first makes it, and the others wait for that one, whether it succeeds or fails.
type Making<E> = OnceLock<Result<Arc<E>>>;

impl EvidenceCache {
    pub fn new(limit_bytes: usize) -> EvidenceCache {
        EvidenceCache {
            limit_bytes,
            entries: Mutex::default(),
        }
    }

    /// What is kept under the key, or what `make` gives. A failure is told to all who waited for it,
    /// and not kept.
    pub fn get<E: Evidence>(
        &self,
        key: E::Key,
        make: impl FnOnce() -> Result<E>,
    ) -> Result<Arc<E>> {
        let making = self.making::<E>(key.clone());
        let made = making.get_or_init(|| {
            let made = catch_unwind(AssertUnwindSafe(make)).unwrap_or_else(|panic| {
                self.settle(&key, &making, None);
                resume_unwind(panic)
            });
            let made = made.map(Arc::new);
            self.settle(&key, &making, made.as_ref().ok().map(|made| made.bytes()));
            made
        });
        made.clone()
    }

    /// What is kept under the key, now the last one asked for. None when there is nothing, or it is
    /// still being made.
    pub fn kept<E: Evidence>(&self, key: &E::Key) -> Option<Arc<E>> {
        kept_in(&mut self.entries(), key)
    }

    /// The cloud, when both it and its points are kept. The points are then the last asked for: a
    /// cloud holds its points and does not count them, so they must not go before it.
    pub fn kept_cloud(&self, key: &CloudKey) -> Option<Arc<Cloud>> {
        self.kept_cloud_with(key, || ())
    }

    /// `between` is for the test: nobody may come between the two looks.
    fn kept_cloud_with(&self, key: &CloudKey, between: impl FnOnce()) -> Option<Arc<Cloud>> {
        let mut entries = self.entries();
        let cloud = kept_in::<Cloud>(&mut entries, key)?;
        between();
        kept_in::<Points>(&mut entries, &key.points).map(|_| cloud)
    }

    /// How many things are kept, and the bytes they take.
    pub fn held(&self) -> (usize, usize) {
        let entries = self.entries();
        let bytes = entries.iter().filter_map(|entry| entry.bytes);
        (bytes.clone().count(), bytes.sum())
    }

    /// How many things of one kind are kept.
    pub fn count_of<E: Evidence>(&self) -> usize {
        let entries = self.entries();
        let of_kind = |entry: &&Entry| entry.bytes.is_some() && entry.making.is::<Making<E>>();
        entries.iter().filter(of_kind).count()
    }

    /// The entry of the key, there already or new, now the last one asked for.
    fn making<E: Evidence>(&self, key: E::Key) -> Arc<Making<E>> {
        let mut entries = self.entries();
        if let Some((at, making)) = found::<E>(&entries, &key) {
            entries[at..].rotate_left(1);
            return making;
        }
        let making = Arc::new(Making::<E>::new());
        entries.push(Entry {
            key: Box::new(key),
            making: making.clone(),
            bytes: None,
        });
        making
    }

    /// Counts what was made and makes room for it; there is nothing to keep without
    /// bytes, nor of one that is over the limit alone.
    fn settle<E: Evidence>(&self, key: &E::Key, making: &Arc<Making<E>>, bytes: Option<usize>) {
        let mut entries = self.entries();
        let own =
            |entry: &Entry| std::ptr::addr_eq(Arc::as_ptr(&entry.making), Arc::as_ptr(making));
        let at = entries.iter().position(own).unwrap_or_else(|| {
            // One that waited for a maker that panicked made it: the entry went with the panic.
            // Whoever came since may have begun another, and the last one made is kept.
            entries.retain(|entry| {
                !entry.making.is::<Making<E>>() || entry.key.downcast_ref() != Some(key)
            });
            entries.push(Entry {
                key: Box::new(key.clone()),
                making: making.clone(),
                bytes: None,
            });
            entries.len() - 1
        });
        if bytes.is_none_or(|bytes| bytes > self.limit_bytes) {
            entries.remove(at);
            return;
        }
        entries[at].bytes = bytes;
        let mut held: usize = entries.iter().filter_map(|entry| entry.bytes).sum();
        entries.retain(|entry| match entry.bytes {
            Some(bytes) if held > self.limit_bytes => {
                held -= bytes;
                false
            }
            _ => true,
        });
    }

    /// Whole after every line that holds it.
    fn entries(&self) -> MutexGuard<'_, Vec<Entry>> {
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// As `EvidenceCache::kept`.
fn kept_in<E: Evidence>(entries: &mut [Entry], key: &E::Key) -> Option<Arc<E>> {
    let (at, making) = found::<E>(entries, key)?;
    let kept = making.get()?.clone().ok()?;
    entries[at..].rotate_left(1);
    Some(kept)
}

/// The entry of the key, and where it is.
fn found<E: Evidence>(entries: &[Entry], key: &E::Key) -> Option<(usize, Arc<Making<E>>)> {
    // the kind is told by the type of `making`: two kinds may have one type of key
    entries.iter().enumerate().find_map(|(at, entry)| {
        let making = Arc::clone(&entry.making).downcast::<Making<E>>().ok()?;
        (entry.key.downcast_ref() == Some(key)).then_some((at, making))
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Barrier;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc::channel;
    use std::thread;

    use sfh_measure::Site;

    use super::*;
    use crate::Error;

    fn key(bid: &str) -> PointsKey {
        let frame = Frame {
            origin: [1.0, 2.0],
            angle_deg: 30.0,
        };
        PointsKey::new(bid, &[], &frame)
    }

    /// Points that take `count * 25` bytes.
    fn points(count: usize) -> Points {
        Points {
            xyz: vec![[0.0; 3]; count],
            noise: vec![false; count],
        }
    }

    fn failure() -> Error {
        Error::file(std::path::Path::new("n/0-0-0-0.laz"), "cut short")
    }

    #[test]
    fn points_are_made_once_for_eight_askers() {
        let cache = EvidenceCache::new(1_000_000);
        let made = AtomicUsize::new(0);
        let together = Barrier::new(8);
        let given: Vec<Arc<Points>> = thread::scope(|scope| {
            let askers = [(); 8].map(|()| {
                scope.spawn(|| {
                    together.wait();
                    cache.get(key("a"), || {
                        made.fetch_add(1, Ordering::Relaxed);
                        Ok(points(10))
                    })
                })
            });
            askers.map(|asker| asker.join().unwrap().unwrap()).into()
        });
        assert_eq!(made.into_inner(), 1);
        assert!(given.iter().all(|one| Arc::ptr_eq(one, &given[0])));
        assert_eq!(cache.held(), (1, 250));
    }

    #[test]
    fn one_building_being_read_holds_up_no_other() {
        let cache = EvidenceCache::new(1_000_000);
        let (tell, told) = channel::<()>();
        let (reads, is_read) = channel::<()>();
        thread::scope(|scope| {
            let cache = &cache;
            let slow = scope.spawn(move || {
                cache.get(key("slow"), || {
                    reads.send(()).unwrap();
                    let _ = told.recv();
                    Ok(points(1))
                })
            });
            is_read.recv().unwrap();
            // a lock held while the first is made would end in a hang here
            cache.get(key("quick"), || Ok(points(2))).unwrap();
            assert_eq!(cache.held(), (1, 50));
            drop(tell);
            slow.join().unwrap().unwrap();
        });
        assert_eq!(cache.held(), (2, 75));
    }

    #[test]
    fn the_least_recently_used_points_go_first() {
        let cache = EvidenceCache::new(100 * 25);
        let was_made = |bid: &str, count: usize| {
            let mut made = false;
            let given = cache.get(key(bid), || {
                made = true;
                Ok(points(count))
            });
            (given.unwrap(), made)
        };
        let (a, _) = was_made("a", 40);
        was_made("b", 40);
        assert!(!was_made("a", 40).1);
        was_made("c", 40);
        assert_eq!(cache.held(), (2, 80 * 25));
        assert!(!was_made("a", 40).1, "it was used after b");
        assert!(was_made("b", 40).1, "it was the least recently used");
        // one that takes nearly all sends out as many as it takes
        was_made("d", 90);
        assert_eq!(cache.held(), (1, 90 * 25));
        assert_eq!(a.xyz.len(), 40, "whoever holds it still has it");
        // one over the limit is given and not kept, and sends out no other
        assert_eq!(was_made("e", 101).0.xyz.len(), 101);
        assert_eq!(cache.held(), (1, 90 * 25));
    }

    #[test]
    fn what_is_looked_for_is_not_made_and_is_held_past_its_time_here() {
        let cache = EvidenceCache::new(100 * 25);
        assert!(cache.kept::<Points>(&key("a")).is_none());
        assert!(cache.entries().is_empty(), "looking leaves nothing");
        cache.get(key("a"), || Ok(points(40))).unwrap();
        cache.get(key("b"), || Ok(points(40))).unwrap();
        let a = cache.kept::<Points>(&key("a")).unwrap();
        // it was asked for after b
        cache.get(key("c"), || Ok(points(40))).unwrap();
        assert!(cache.kept::<Points>(&key("b")).is_none());
        assert!(cache.kept::<Points>(&key("a")).is_some());
        cache.get(key("d"), || Ok(points(100))).unwrap();
        assert!(cache.kept::<Points>(&key("a")).is_none());
        assert_eq!(cache.held(), (1, 100 * 25), "not over the limit");
        assert_eq!(a.xyz.len(), 40, "whoever holds it still has it");
    }

    /// A cloud holds its points, and does not count them.
    #[test]
    fn no_cloud_stays_without_its_points_when_another_comes_during_a_look() {
        let nowhere = Site {
            bid: "a".into(),
            footprint: Ground::from_rings(&[]),
            neighbours: vec![],
            lots: Ground::from_rings(&[]),
        };
        let cloud = || Ok(Cloud::of(Arc::new(points(10)), &nowhere, &[]));
        let cloud_key = CloudKey::new(&key("a"), &[]);
        let bytes = cloud().unwrap().bytes();
        // with these two, the least that comes sends one of them out
        let cache = EvidenceCache::new(bytes + 250);
        cache.get(cloud_key.clone(), cloud).unwrap();
        cache.get(key("a"), || Ok(points(10))).unwrap();
        let another_comes = || {
            // on this thread it would wait for ever where nobody can come
            let can_come = cache.entries.try_lock().is_ok();
            if can_come {
                cache.get(key("b"), || Ok(points(1))).unwrap();
            }
        };
        cache.kept_cloud_with(&cloud_key, another_comes);
        // and one after the look, when the cloud has to go first
        cache.get(key("c"), || Ok(points(1))).unwrap();
        let has_cloud = cache.kept::<Cloud>(&cloud_key).is_some();
        let has_points = cache.kept::<Points>(&key("a")).is_some();
        assert_eq!((has_cloud, has_points), (false, true));
    }

    #[test]
    fn what_is_being_made_is_not_waited_for() {
        let cache = EvidenceCache::new(1_000_000);
        let made = cache.get(key("a"), || {
            // a look that waited for the maker would hang here
            assert!(cache.kept::<Points>(&key("a")).is_none());
            Ok(points(1))
        });
        made.unwrap();
        assert!(cache.kept::<Points>(&key("a")).is_some());
    }

    #[test]
    fn a_failed_read_is_not_kept() {
        let cache = EvidenceCache::new(1_000_000);
        let failed = cache.get::<Points>(key("a"), || Err(failure()));
        assert!(failed.unwrap_err().to_string().contains("cut short"));
        assert_eq!(cache.held(), (0, 0));
        assert_eq!(cache.get(key("a"), || Ok(points(3))).unwrap().xyz.len(), 3);
    }

    #[test]
    fn a_read_that_panics_is_made_again() {
        let cache = EvidenceCache::new(1_000_000);
        let panics = || cache.get::<Points>(key("a"), || panic!("in a test"));
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(panics)).is_err());
        assert!(cache.entries().is_empty(), "nothing is left of it");
        cache.get(key("a"), || Ok(points(3))).unwrap();
        assert_eq!(cache.held(), (1, 75));
    }

    #[test]
    fn what_a_waiter_makes_after_a_panic_is_kept() {
        let cache = EvidenceCache::new(1_000_000);
        // what one that waits for the first maker has in hand
        let making = cache.making::<Points>(key("a"));
        let panics = || cache.get::<Points>(key("a"), || panic!("in a test"));
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(panics)).is_err());
        let made = Arc::new(points(3));
        making.get_or_init(|| Ok(made.clone())).as_ref().unwrap();
        cache.settle::<Points>(&key("a"), &making, Some(75));
        assert_eq!(cache.held(), (1, 75));
        let given = cache.get(key("a"), || panic!("it is kept")).unwrap();
        assert!(Arc::ptr_eq(&given, &made));
    }

    #[test]
    fn a_cloud_is_kept_by_its_points_and_the_models_outline() {
        let cache = EvidenceCache::new(1_000_000_000);
        let square = |side: f64| {
            Ground::from_rings(&[vec![[0.0, 0.0], [side, 0.0], [side, side], [0.0, side]]])
        };
        let site = Site {
            bid: "a".into(),
            footprint: square(5.0),
            neighbours: vec![],
            lots: square(5.0),
        };
        let made = AtomicUsize::new(0);
        let get = |outlines: &[Ground]| {
            let make = || {
                made.fetch_add(1, Ordering::Relaxed);
                Ok(Cloud::of(Arc::new(points(10)), &site, outlines))
            };
            cache.get(CloudKey::new(&key("a"), outlines), make).unwrap()
        };
        let first = get(&[square(6.0)]);
        assert!(Arc::ptr_eq(&first, &get(&[square(6.0)])));
        get(&[square(7.0)]);
        get(&[]);
        assert_eq!(made.into_inner(), 3);
        cache.get(key("a"), || Ok(points(10))).unwrap();
        assert_eq!(
            (cache.count_of::<Points>(), cache.count_of::<Cloud>()),
            (1, 3)
        );
        assert!(cache.held().1 > first.bytes());
    }

    #[test]
    fn another_frame_or_another_kind_is_another_thing() {
        struct Name(String);
        impl Evidence for Name {
            type Key = PointsKey;
            fn bytes(&self) -> usize {
                self.0.len()
            }
        }
        let cache = EvidenceCache::new(100);
        cache.get(key("a"), || Ok(points(2))).unwrap();
        let mut turned = key("a");
        turned.frame[2] = 31f64.to_bits();
        cache.get(turned, || Ok(points(1))).unwrap();
        cache.get(key("a"), || Ok(Name("a name".into()))).unwrap();
        assert_eq!(cache.held(), (3, 81));
        // all under one limit
        cache.get(key("b"), || Ok(points(1))).unwrap();
        assert_eq!(cache.held(), (3, 56));
    }
}
