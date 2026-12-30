//! `serve` itself on a thread, with the fake worker and a made city, for the tests of its jobs and
//! its commands.

use std::collections::HashMap;
use std::fs;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use assay::{
    Home, Reply, Request, Result, ServerOptions, Version, WorkerLimits, find_node, read_frame,
    serve, version_of, write_frame,
};
use serde_json::Value;
use sfh_evidence::{Fetch, FetchError};
use tempfile::TempDir;

use super::{PATIENCE, fake_worker, folder, wait_until};

/// Files by the end of their address, and every address asked for. The rest is a 404.
#[derive(Default)]
pub struct Served {
    pub files: Mutex<HashMap<String, Vec<u8>>>,
    pub asked: Mutex<Vec<String>>,
    /// A photo's tile is held until this file is there.
    pub gate: Mutex<Option<PathBuf>>,
}

impl Fetch for Served {
    fn get(&self, url: &str) -> std::result::Result<Vec<u8>, FetchError> {
        self.asked.lock().unwrap().push(url.to_owned());
        let gate = self.gate.lock().unwrap().clone();
        if let Some(gate) = gate.filter(|_| url.contains("tile.sf.gov")) {
            wait_until(|| gate.exists());
        }
        let files = self.files.lock().unwrap();
        let found = files.iter().find(|(end, _)| url.contains(end.as_str()));
        found.map_or(Err(FetchError::Status(404)), |(_, file)| Ok(file.clone()))
    }
}

/// A cache with servers, and a worktree with shape files for the fake worker.
pub struct Place {
    pub folder: TempDir,
    jobs: usize,
    /// What the servers download, by address.
    pub web: Arc<Served>,
}

impl Place {
    pub fn new(jobs: usize) -> Place {
        let folder = folder();
        fs::create_dir_all(folder.path().join("tree/pipeline/towers")).unwrap();
        Place {
            folder,
            jobs,
            web: Arc::default(),
        }
    }

    pub fn at(&self, path: &str) -> PathBuf {
        self.folder.path().join(path)
    }

    pub fn write_shape(&self, name: &str, does: Value) {
        let file = self.at(&format!("tree/pipeline/towers/{name}.json"));
        fs::write(file, does.to_string()).unwrap();
    }

    /// The server that the real client finds for the worktree: the cache is the place's folder.
    pub fn server_for_client(&self) -> Server {
        fs::write(self.at("tree/.nvmrc"), "24\n").unwrap();
        fs::create_dir_all(self.at("tree/pipeline/assayer")).unwrap();
        fs::write(self.at("tree/pipeline/assayer/inputs.txt"), "").unwrap();
        let tree = self.at("tree");
        let version = version_of(&tree, &find_node(&tree).unwrap()).unwrap();
        let ready = self.at("assayer").join(&version.0).join("ready");
        fs::create_dir_all(ready.parent().unwrap()).unwrap();
        fs::write(ready, "").unwrap();
        self.server_of(version, "echo made >> \"$0\"; echo \"$0\"")
    }

    pub fn server(&self, version: &str) -> Server {
        self.server_with(version, "echo made >> \"$0\"; echo \"$0\"")
    }

    /// A server whose city is made by the script, which is given the path of a file for its marks.
    pub fn server_with(&self, version: &str, city: &str) -> Server {
        self.server_of(Version(version.repeat(16)), city)
    }

    fn server_of(&self, version: Version, city: &str) -> Server {
        let home = Home {
            root: self.at("assayer"),
        };
        let dir = home.version_dir(&version);
        fs::create_dir_all(dir.join("code")).unwrap();
        let mut city: Vec<_> = ["/bin/sh", "-c", city].map(Into::into).into();
        city.push(self.at("city").into());
        let options = ServerOptions {
            home,
            version: version.clone(),
            idle: Duration::from_secs(600),
            client_wait: Duration::from_secs(30),
            say_after: Duration::ZERO,
            worker: [fake_worker(), vec![self.at("asks").into()]].concat(),
            city,
            limits: WorkerLimits::default(),
            jobs: self.jobs,
            survey: self.at("ept"),
            survey_fetch: self.web.clone(),
            imagery: self.at("imagery"),
            photo_fetch: self.web.clone(),
        };
        let server = Server {
            socket: dir.join("socket"),
            version,
            worktree: self.at("tree"),
            serving: Some(thread::spawn(|| serve(options))),
        };
        wait_until(|| UnixStream::connect(&server.socket).is_ok());
        server
    }
}

pub struct Server {
    socket: PathBuf,
    version: Version,
    worktree: PathBuf,
    serving: Option<JoinHandle<Result<()>>>,
}

impl Server {
    pub fn asked(&self, words: &str) -> UnixStream {
        self.asked_from(&self.worktree, words)
    }

    /// As a client in that worktree does.
    pub fn asked_from(&self, worktree: &Path, words: &str) -> UnixStream {
        self.asked_with(worktree, words, None)
    }

    /// The end of the answer to a client that had this on its standard input.
    pub fn done_with(&self, words: &str, input: &str) -> (i32, String, String) {
        last(&mut self.asked_with(&self.worktree, words, Some(input)))
    }

    pub fn asked_with(&self, worktree: &Path, words: &str, input: Option<&str>) -> UnixStream {
        let mut client = UnixStream::connect(&self.socket).unwrap();
        client.set_read_timeout(Some(PATIENCE)).unwrap();
        let request = Request {
            version: self.version.0.clone(),
            worktree: worktree.to_owned(),
            cwd: worktree.to_owned(),
            words: words.split(' ').map(str::to_owned).collect(),
            input: input.map(str::to_owned),
            may_repeat: false,
        };
        write_frame(&mut client, &request, &[]).unwrap();
        client
    }

    pub fn done(&self, words: &str) -> (i32, String, String) {
        last(&mut self.asked(words))
    }

    pub fn status(&self) -> String {
        self.done("status").1
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let stop = self.asked("stop");
        let ended = self.serving.take().unwrap().join();
        // it lets go of whoever asked for the end only then
        drop(stop);
        if !thread::panicking() {
            ended.unwrap().unwrap();
        }
    }
}

pub fn next(client: &mut UnixStream) -> Reply {
    read_frame(client).unwrap().expect("a reply").0
}

/// The end of the answer, whatever is said before.
pub fn last(client: &mut UnixStream) -> (i32, String, String) {
    loop {
        if let Reply::Done { code, out, err } = next(client) {
            return (code, out, err);
        }
    }
}

/// How many tiles of the City's photos a client is told that it waits for.
pub fn fetching(client: &mut UnixStream) -> usize {
    match next(client) {
        Reply::Fetching { left, .. } => left,
        other => panic!("{other:?}"),
    }
}

/// What a client is told of its wait.
pub fn waiting(client: &mut UnixStream) -> (usize, String) {
    match next(client) {
        Reply::Waiting { ahead, why, .. } => (ahead, why),
        other => panic!("{other:?}"),
    }
}
