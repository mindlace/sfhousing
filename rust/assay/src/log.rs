use std::fmt::Display;
use std::io::{self, Write};

/// A line in the server's log. `eprintln!` would panic where it cannot be written, as on a full
/// disk, and the work that had something to say would end by it.
pub(crate) fn log(line: impl Display) {
    // in one piece, so that the lines of two threads do not mix
    let _ = io::stderr().write_all(format!("{line}\n").as_bytes());
}
