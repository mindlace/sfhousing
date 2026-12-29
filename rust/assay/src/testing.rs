//! What the unit tests share.

use std::sync::mpsc::{RecvTimeoutError, channel};
use std::thread;
use std::time::Duration;

/// How long a test waits for what is about to happen before it fails.
const PATIENCE: Duration = Duration::from_secs(20);

/// Runs the test on a thread, so that a call that never ends is a failure and no hang.
pub fn ends(test: impl FnOnce() + Send + 'static) {
    let (tell, told) = channel();
    let running = thread::spawn(move || {
        test();
        tell.send(()).unwrap();
    });
    // a test that failed has dropped `tell`, and ends with its own message
    let end = told.recv_timeout(PATIENCE);
    assert_ne!(end, Err(RecvTimeoutError::Timeout), "a call waits for ever");
    running.join().unwrap();
}
