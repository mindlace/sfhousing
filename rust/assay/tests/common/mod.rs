//! What the tests of the line, the workers and their server share.
#![allow(dead_code)] // each test file uses some of it

pub mod server;

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use assay::{Ask, find_node};
use serde_json::Value;

/// How long a test waits for what is about to happen before it fails.
pub const PATIENCE: Duration = Duration::from_secs(20);

pub fn wait_until(is_so: impl Fn() -> bool) {
    let started = Instant::now();
    while !is_so() {
        assert!(started.elapsed() < PATIENCE, "it did not come to be");
        thread::sleep(Duration::from_millis(2));
    }
}

/// A folder with a short path, since a socket's has to be.
pub fn folder() -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix("assay-")
        .tempdir_in("/tmp")
        .unwrap()
}

/// The command that starts fake-worker.mjs.
pub fn fake_worker() -> Vec<OsString> {
    let tests = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let node = find_node(&tests.join("../../..")).unwrap();
    vec![node.into(), tests.join("fake-worker.mjs").into()]
}

/// A check whose text tells the fake worker what to do.
pub fn check(does: Value) -> Ask {
    Ask::Check {
        towers_dir: "/none".into(),
        name: "a.json".into(),
        text: does.to_string(),
    }
}

pub fn lines(path: &Path) -> Vec<String> {
    fs::read_to_string(path).map_or(vec![], |text| text.lines().map(str::to_owned).collect())
}

/// A file whose coming lets go what holds for it. It comes with the end of the test at the latest,
/// so that a failure leaves nothing waiting.
pub struct Gate(pub PathBuf);

impl Gate {
    pub fn open(&self) {
        fs::write(&self.0, "").unwrap();
    }
}

impl Drop for Gate {
    fn drop(&mut self) {
        let _ = fs::write(&self.0, "");
    }
}

pub fn is_alive(pid: &str) -> bool {
    let ps = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", pid])
        .output()
        .unwrap();
    let state = String::from_utf8(ps.stdout).unwrap();
    !state.trim().is_empty() && !state.starts_with('Z')
}
