use std::io::{self, ErrorKind, Read, Write};
use std::os::unix::net::UnixStream;
use std::time::{Duration, Instant};

use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::io::Errno;

/// A stream up to a moment, whatever the number of reads and writes: a limit on each would let the
/// other side, giving or taking a byte now and then, go on for ever. The system's own limit is even
/// less: it begins again at each byte within one write.
pub(crate) struct Until<'a> {
    stream: &'a UnixStream,
    end: Instant,
}

impl Until<'_> {
    /// The stream does not block from here on: the waiting is done in `poll`.
    pub(crate) fn new(stream: &UnixStream, wait: Duration) -> io::Result<Until<'_>> {
        stream.set_nonblocking(true)?;
        Ok(Until {
            stream,
            end: Instant::now() + wait,
        })
    }

    /// Does `once` as soon as the stream is ready for it.
    fn when<T>(&self, ready: PollFlags, mut once: impl FnMut() -> io::Result<T>) -> io::Result<T> {
        loop {
            let left = self.end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(ErrorKind::TimedOut.into());
            }
            let left = Timespec {
                tv_sec: left.as_secs() as _,
                tv_nsec: left.subsec_nanos() as _,
            };
            match poll(&mut [PollFd::new(self.stream, ready)], Some(&left)) {
                Ok(0) | Err(Errno::INTR) => continue,
                Ok(_) => {}
                Err(why) => return Err(why.into()),
            }
            match once() {
                Err(why) if why.kind() == ErrorKind::WouldBlock => {}
                done => return done,
            }
        }
    }
}

impl Read for Until<'_> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let mut stream = self.stream;
        self.when(PollFlags::IN, || stream.read(bytes))
    }
}

impl Write for Until<'_> {
    /// Writes what fits.
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let mut stream = self.stream;
        self.when(PollFlags::OUT, || stream.write(bytes))
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::thread;

    use super::*;

    /// More than a socket holds, made ahead: the time to make it is no part of the limit.
    const BYTES: usize = 1_000_000;
    const LIMIT: Duration = Duration::from_millis(100);

    /// How a client is let go that reads `most` bytes at a time, with a pause before each.
    fn let_go(client: UnixStream, stream: UnixStream, most: usize) -> io::Error {
        let slow = thread::spawn(move || {
            let mut bytes = vec![0; most];
            while matches!((&client).read(&mut bytes), Ok(read) if read > 0) {
                thread::sleep(Duration::from_millis(5));
            }
        });
        let bytes = vec![b'x'; BYTES];
        let written = Until::new(&stream, LIMIT).unwrap().write_all(&bytes);
        drop(stream);
        slow.join().unwrap();
        written.expect_err("it was given all of it")
    }

    #[test]
    fn a_client_that_takes_nothing_is_let_go() {
        let (stream, client) = UnixStream::pair().unwrap();
        let written = Until::new(&stream, LIMIT)
            .unwrap()
            .write_all(&vec![b'x'; BYTES]);
        assert_eq!(written.unwrap_err().kind(), ErrorKind::TimedOut);
        drop(client);
    }

    #[test]
    fn a_client_that_takes_a_little_at_a_time_is_let_go_too() {
        let (stream, client) = UnixStream::pair().unwrap();
        let error = let_go(client, stream, 512);
        assert_eq!(error.kind(), ErrorKind::TimedOut);
    }

    #[test]
    fn a_client_that_takes_all_gets_all() {
        let (stream, mut client) = UnixStream::pair().unwrap();
        let bytes: Vec<u8> = (0..BYTES).map(|i| (i % 251) as u8).collect();
        let taken = thread::spawn(move || {
            let mut taken = Vec::new();
            client.read_to_end(&mut taken).unwrap();
            taken
        });
        Until::new(&stream, Duration::from_secs(20))
            .unwrap()
            .write_all(&bytes)
            .unwrap();
        drop(stream);
        assert!(taken.join().unwrap() == bytes);
    }
}
