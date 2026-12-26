//! `scripts/assay` on a small made tree: the program it builds, and the servers that start and end.
//! Everything is as in use but two programs, which are short scripts here: `cargo`, which puts the
//! program of this test run where a build would, and `node`, which copies the tree as prepare.ts
//! does. Each test ends the servers it started, by the id in their lock files.

use std::collections::BTreeSet;
use std::fs::{self, File, Permissions, TryLockError};
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, SystemTime};

use assay::{Reply, Request, read_frame, write_frame};
use tempfile::TempDir;

const WORKER: &str = "pipeline/assayer/worker.ts";

const CARGO: &str = r#"#!/bin/sh
set -eu
[ "$(basename "$PWD")" = rust ]
echo "$@" >> "$HOME/builds"
mkdir -p target/release
rm -f target/release/assay
cp "$HOME/program" target/release/assay
[ ! -e "$HOME/edit-in-build" ] || echo '// more' >> assay/src/main.rs
"#;

// node --import tsx <prepare.ts> <worktree> <folder> <version>
const NODE: &str = r#"#!/bin/sh
set -eu
[ "$3" = "$4/pipeline/assayer/prepare.ts" ]
echo "$6" >> "$HOME/copies"
cd "$4"
[ ! -e "$HOME/edit-in-copy" ] || echo '// more' >> pipeline/assayer/worker.ts
for path in pipeline/assayer/inputs.txt $(cat pipeline/assayer/inputs.txt); do
  mkdir -p "$(dirname "$5/code/$path")"
  cp -R "$path" "$5/code/$path"
done
rm -rf "$5/code/rust/target"
"#;

struct Place {
    folder: TempDir,
}

impl Place {
    fn new() -> Place {
        // a short path, as sockets need: macOS keeps its temporary folder deep
        let folder = tempfile::Builder::new()
            .prefix("assay-")
            .tempdir_in("/tmp")
            .unwrap();
        let place = Place { folder };
        place.write(
            "tree/pipeline/assayer/inputs.txt",
            "pipeline/assayer/worker.ts\nrust\n",
        );
        place.write(&format!("tree/{WORKER}"), "answer();\n");
        place.write("tree/rust/Cargo.toml", "[workspace]\n");
        place.write("tree/rust/assay/src/main.rs", "fn main() {}\n");
        place.write("tree/.nvmrc", "24\n");
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/assay");
        fs::create_dir_all(place.at("tree/scripts")).unwrap();
        fs::copy(script, place.at("tree/scripts/assay")).unwrap();
        fs::copy(env!("CARGO_BIN_EXE_assay"), place.at("program")).unwrap();
        place.write_program("bin/cargo", CARGO);
        place.write_program("nvm/versions/node/v24.9.0/bin/node", NODE);
        place
    }

    fn at(&self, path: &str) -> PathBuf {
        self.folder.path().join(path)
    }

    fn write(&self, path: &str, text: &str) {
        let file = self.at(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn write_program(&self, path: &str, text: &str) {
        // another file, not other bytes in one that may be running
        let _ = fs::remove_file(self.at(path));
        self.write(path, text);
        fs::set_permissions(self.at(path), Permissions::from_mode(0o755)).unwrap();
    }

    fn lines(&self, path: &str) -> usize {
        fs::read_to_string(self.at(path)).map_or(0, |text| text.lines().count())
    }

    fn set_env(&self, command: &mut Command) {
        let path = format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", self.at("bin").display());
        command
            .env_clear()
            .env("PATH", path)
            .env("HOME", self.folder.path())
            .env("NVM_DIR", self.at("nvm"))
            .env("SFH_CACHE_DIR", self.at("cache"));
    }

    fn command(&self, word: &str) -> Command {
        let mut command = Command::new(self.at("tree/scripts/assay"));
        self.set_env(&mut command);
        command.arg(word).stdin(Stdio::null());
        command
    }

    fn run(&self, word: &str) -> Said {
        Said::of(self.command(word).output().unwrap())
    }

    /// The folders in `assayer/` that are named as versions are.
    fn versions(&self) -> Vec<String> {
        let Ok(entries) = fs::read_dir(self.at("cache/assayer")) else {
            return Vec::new();
        };
        let mut names: Vec<String> = entries
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.len() == 16 && name.bytes().all(|b| b.is_ascii_hexdigit()))
            .collect();
        names.sort();
        names
    }

    /// The only version's folder.
    fn version(&self) -> String {
        let [version] = self.versions().try_into().unwrap();
        version
    }

    fn in_version(&self, version: &str, name: &str) -> PathBuf {
        self.at("cache/assayer").join(version).join(name)
    }

    fn mode(&self, version: &str, name: &str) -> u32 {
        let found = fs::metadata(self.in_version(version, name)).unwrap();
        found.permissions().mode() & 0o777
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        for version in self.versions() {
            let path = self.in_version(&version, "server.lock");
            let Ok(mut lock) = File::open(path) else {
                continue;
            };
            // a free lock is a dead server's, whose id may be another process's by now
            if matches!(lock.try_lock(), Err(TryLockError::WouldBlock)) {
                let mut pid = String::new();
                let _ = lock.read_to_string(&mut pid);
                kill(pid.trim());
                // free once the process is gone
                let _ = lock.lock();
            }
        }
    }
}

fn kill(pid: &str) {
    assert!(pid.parse::<u32>().is_ok_and(|pid| pid > 1), "{pid:?}");
    let _ = Command::new("kill").args(["-9", pid]).status();
}

#[derive(Debug)]
struct Said {
    code: Option<i32>,
    out: String,
    err: String,
}

impl Said {
    fn of(output: Output) -> Said {
        Said {
            code: output.status.code(),
            out: String::from_utf8(output.stdout).unwrap(),
            err: String::from_utf8(output.stderr).unwrap(),
        }
    }

    fn ok(self) -> String {
        assert_eq!(self.code, Some(0), "{self:?}");
        self.out
    }

    /// The error text of a command that ended with 2.
    fn failed(self) -> String {
        assert_eq!(self.code, Some(2), "{self:?}");
        self.err
    }
}

/// Every process id a text names.
fn pids(text: &str) -> BTreeSet<String> {
    text.split("pid ")
        .skip(1)
        .map(|rest| rest.chars().take_while(char::is_ascii_digit).collect())
        .collect()
}

#[test]
fn eight_clients_at_once_make_one_server() {
    let place = Place::new();
    place.run("status").ok(); // builds the program
    let clients: Vec<_> = (0..8)
        .map(|_| {
            let mut command = place.command("start");
            command.stdout(Stdio::piped()).stderr(Stdio::piped());
            command.spawn().unwrap()
        })
        .collect();
    let answers: String = clients
        .into_iter()
        .map(|client| Said::of(client.wait_with_output().unwrap()).ok())
        .collect();
    assert_eq!(answers.lines().count(), 8);
    assert_eq!(pids(&answers).len(), 1, "{answers}");
    let status = place.run("status").ok();
    assert_eq!(status.lines().count(), 1, "{status}");
    assert_eq!(pids(&status), pids(&answers));
    assert!(status.contains("0 running  0 waiting"), "{status}");
    assert!(!status.contains("? MB"), "{status}");
    assert_eq!(place.lines("copies"), 1);
}

#[test]
fn an_uncommitted_edit_gets_another_server() {
    let place = Place::new();
    let first = pids(&place.run("start").ok());
    place.write(&format!("tree/{WORKER}"), "answer(1);\n");
    let second = pids(&place.run("start").ok());
    assert_ne!(first, second);
    let status = place.run("status").ok();
    assert_eq!(status.lines().count(), 2, "{status}");
    assert_eq!(pids(&status), &first | &second);
    let own: Vec<&str> = status
        .lines()
        .filter(|line| line.ends_with("(this worktree's)"))
        .collect();
    let [own] = own[..] else { panic!("{status}") };
    assert_eq!(pids(own), second);

    // the first code again finds the first server
    place.write(&format!("tree/{WORKER}"), "answer();\n");
    assert_eq!(pids(&place.run("start").ok()), first);
    assert_eq!(place.lines("copies"), 2);
}

#[test]
fn a_killed_server_is_started_again_once() {
    let place = Place::new();
    let first = pids(&place.run("start").ok());
    kill(first.first().unwrap());
    let second = pids(&place.run("start").ok());
    assert_eq!(second.len(), 1);
    assert_ne!(first, second);
    assert_eq!(pids(&place.run("status").ok()), second);
    assert_eq!(place.lines("copies"), 1);
}

/// Not a test: the server of the next one, which runs this file's program under this name.
#[test]
#[ignore = "a program that another test starts"]
fn dying_server() {
    let Some(socket) = std::env::var_os("DYING_SERVER_SOCKET") else {
        return;
    };
    let _ = fs::remove_file(&socket);
    let listener = UnixListener::bind(&socket).unwrap();
    println!("\nready");
    let (mut client, _) = listener.accept().unwrap();
    let _ = read_frame::<Request>(&mut client);
    eprintln!("dying");
    std::process::exit(1);
}

#[test]
fn a_server_that_dies_twice_is_an_error() {
    let place = Place::new();
    place.run("start").ok();
    place.run("stop").ok();
    let version = place.version();
    let program = format!(
        "#!/bin/sh\nDYING_SERVER_SOCKET='{}' exec '{}' --exact dying_server --ignored --nocapture\n",
        place.in_version(&version, "socket").display(),
        std::env::current_exe().unwrap().display()
    );
    place.write_program(&format!("cache/assayer/{version}/assay"), &program);
    let log = place.in_version(&version, "server.log");
    let err = place.run("start").failed();
    assert!(err.contains("ended twice"), "{err}");
    assert!(err.contains(log.to_str().unwrap()), "{err}");
    let said = fs::read_to_string(log).unwrap();
    assert_eq!(said.matches("dying").count(), 2, "{said}");
}

#[test]
fn a_server_that_cannot_start_is_an_error_and_sees_no_key() {
    let place = Place::new();
    place.run("start").ok();
    place.run("stop").ok();
    let version = place.version();
    place.write_program(
        &format!("cache/assayer/{version}/assay"),
        "#!/bin/sh\nenv >&2\nexit 7\n",
    );
    let mut command = place.command("start");
    command
        .env("SOME_API_KEY", "secret")
        .env("NODE_OPTIONS", "--no-warnings");
    let err = Said::of(command.output().unwrap()).failed();
    let log = place.in_version(&version, "server.log");
    assert!(err.contains("ended as it started"), "{err}");
    assert!(err.contains(log.to_str().unwrap()), "{err}");
    let seen = fs::read_to_string(log).unwrap();
    assert!(seen.contains("SFH_CACHE_DIR="), "{seen}");
    assert!(!seen.contains("secret"), "{seen}");
    assert!(!seen.contains("NODE_OPTIONS"), "{seen}");
}

#[test]
fn an_idle_server_ends_and_leaves_no_socket() {
    let place = Place::new();
    place.run("start").ok();
    place.run("stop").ok();
    let version = place.version();
    let mut server = Command::new(place.in_version(&version, "assay"));
    place.set_env(&mut server);
    let ended = server
        .args(["serve", "--version", &version, "--idle", "1", "--node"])
        .arg(place.at("nvm/versions/node/v24.9.0/bin/node"))
        .stdin(Stdio::null())
        .output()
        .unwrap();
    let said = Said::of(ended);
    assert!(said.err.contains("listens"), "{said:?}");
    assert_eq!(said.ok(), "ready\n");
    assert!(!place.in_version(&version, "socket").exists());
}

#[test]
fn stop_returns_once_the_server_is_gone() {
    let place = Place::new();
    let pid = pids(&place.run("start").ok());
    assert_eq!(pids(&place.run("stop").ok()), pid);
    let version = place.version();
    let lock = File::open(place.in_version(&version, "server.lock")).unwrap();
    lock.try_lock().unwrap();
    assert!(!place.in_version(&version, "socket").exists());
}

#[test]
fn status_and_stop_start_no_server() {
    let place = Place::new();
    assert_eq!(place.run("status").ok(), "no server is running\n");
    assert!(place.run("stop").ok().contains("no server runs"));
    assert_eq!(place.versions(), Vec::<String>::new());
}

#[test]
fn the_socket_is_this_users_alone() {
    let place = Place::new();
    place.run("start").ok();
    let version = place.version();
    assert_eq!(place.mode(&version, "socket"), 0o600);
    assert_eq!(place.mode(&version, ""), 0o700);
}

#[test]
fn a_server_refuses_another_versions_request() {
    let place = Place::new();
    place.run("start").ok();
    let version = place.version();
    let mut server = UnixStream::connect(place.in_version(&version, "socket")).unwrap();
    let request = Request {
        version: "0123456789abcdef".into(),
        worktree: place.at("tree"),
        cwd: place.at("tree"),
        words: vec!["stop".into()],
    };
    write_frame(&mut server, &request, &[]).unwrap();
    let (reply, _) = read_frame::<Reply>(&mut server).unwrap().unwrap();
    let Reply::Done { code, out, err } = reply else {
        panic!("{reply:?}")
    };
    assert_eq!((code, out.as_str()), (2, ""));
    assert!(err.contains("0123456789abcdef"), "{err}");
    // and it has not ended
    assert_eq!(place.run("status").ok().lines().count(), 1);
}

#[test]
fn a_client_that_says_nothing_or_nonsense_harms_nobody() {
    let place = Place::new();
    let pid = pids(&place.run("start").ok());
    let socket = place.in_version(&place.version(), "socket");
    drop(UnixStream::connect(&socket).unwrap());
    let mut nonsense = UnixStream::connect(&socket).unwrap();
    nonsense.write_all(b"\x02\0\0\0\0\0\0\0no").unwrap();
    let mut answer = Vec::new();
    nonsense.read_to_end(&mut answer).unwrap();
    assert_eq!(answer, b"");
    assert_eq!(pids(&place.run("start").ok()), pid);
}

#[test]
fn a_folder_left_half_made_is_made_again() {
    let place = Place::new();
    place.run("start").ok();
    place.run("stop").ok();
    let version = place.version();
    fs::remove_file(place.in_version(&version, "ready")).unwrap();
    fs::remove_file(place.in_version(&version, "assay")).unwrap();
    place.write(&format!("cache/assayer/{version}.partial/code/junk"), "");
    place.run("start").ok();
    assert_eq!(place.lines("copies"), 2);
    assert!(
        !place
            .at(&format!("cache/assayer/{version}.partial"))
            .exists()
    );
    assert!(!place.in_version(&version, "code/junk").exists());
}

#[test]
fn an_edit_while_the_code_is_copied_stops_it() {
    let place = Place::new();
    place.write("edit-in-copy", "");
    let err = place.run("start").failed();
    assert!(
        err.contains("the tools changed while they were copied: run it again"),
        "{err}"
    );
    assert_eq!(place.versions(), Vec::<String>::new());
    fs::remove_file(place.at("edit-in-copy")).unwrap();
    place.run("start").ok();
}

#[test]
fn a_program_of_older_code_starts_no_server() {
    let place = Place::new();
    place.run("status").ok();
    let programs = fs::read_dir(place.at("cache/assayer/programs")).unwrap();
    let [program] = programs
        .map(|entry| entry.unwrap().path().join("assay"))
        .collect::<Vec<_>>()
        .try_into()
        .unwrap();
    // as when rust/ is edited between the script's look at it and the program's
    place.write("tree/rust/assay/src/more.rs", "");
    let mut client = Command::new(program);
    place.set_env(&mut client);
    client.arg("--worktree").arg(place.at("tree")).arg("start");
    let err = Said::of(client.output().unwrap()).failed();
    assert!(err.contains("the tools changed"), "{err}");
    assert_eq!(place.versions(), Vec::<String>::new());
}

#[test]
fn versions_nobody_calls_are_cleared_and_nothing_else() {
    let place = Place::new();
    place.run("start").ok();
    let used = place.version();
    let days = |days: u64| SystemTime::now() - Duration::from_secs(days * 24 * 60 * 60);
    let made = |name: &str, age: SystemTime| {
        place.write(&format!("cache/assayer/{name}/ready"), "");
        let ready = place.at(&format!("cache/assayer/{name}/ready"));
        let ready = File::options().append(true).open(ready).unwrap();
        ready.set_modified(age).unwrap();
    };
    // the running one's too: its server holds the lock
    made(&used, days(15));
    made("00000000000000aa", days(15));
    made("00000000000000bb", days(13));
    for other in [
        "city",
        "slots",
        "programs/00000000000000aa",
        "00000000000000aa.keep",
    ] {
        made(other, days(15));
    }
    place.write(&format!("tree/{WORKER}"), "answer(1);\n");
    place.run("start").ok();
    let left = place.versions();
    assert_eq!(left.len(), 3, "{left:?}");
    assert!(left.contains(&used) && left.contains(&"00000000000000bb".to_owned()));
    for other in [
        "city",
        "slots",
        "programs/00000000000000aa",
        "00000000000000aa.keep",
    ] {
        assert!(
            place.at(&format!("cache/assayer/{other}/ready")).exists(),
            "{other}"
        );
    }
}

#[test]
fn a_cache_too_deep_for_a_socket_is_an_error_that_says_so() {
    let place = Place::new();
    let mut command = place.command("start");
    command.env("SFH_CACHE_DIR", place.at(&"deep/".repeat(20)));
    let err = Said::of(command.output().unwrap()).failed();
    assert!(err.contains("SFH_CACHE_DIR"), "{err}");
}

#[test]
fn unknown_words_print_the_usage() {
    let place = Place::new();
    assert!(
        place
            .run("nonsense")
            .failed()
            .contains("usage: scripts/assay")
    );
}

#[test]
fn the_program_is_built_once_for_its_code() {
    let place = Place::new();
    let building = "building the assayer (about a minute, once for this code)";
    let first = place.run("status");
    assert!(first.err.contains(building), "{first:?}");
    first.ok();
    let again = place.run("status");
    assert_eq!(again.err, "");
    place.write("tree/rust/target/other", "");
    place.write("tree/rust/golden/other", "");
    place.run("status").ok();
    let built = fs::read_to_string(place.at("builds")).unwrap();
    assert_eq!(built.lines().count(), 1, "{built}");
    assert!(built.starts_with("build --release --locked"), "{built}");

    place.write("tree/rust/assay/src/more.rs", "");
    assert!(place.run("status").err.contains(building));
    assert_eq!(place.lines("builds"), 2);
}

#[test]
fn an_edit_while_the_program_is_built_stops_it() {
    let place = Place::new();
    place.write("edit-in-build", "");
    let err = place.run("status").failed();
    assert!(
        err.contains("the tools changed while they were built: run it again"),
        "{err}"
    );
    let programs = fs::read_dir(place.at("cache/assayer/programs")).unwrap();
    let assays = programs.filter(|entry| entry.as_ref().unwrap().path().join("assay").exists());
    assert_eq!(assays.count(), 0);
}

#[test]
fn without_cargo_it_says_what_to_run() {
    let place = Place::new();
    fs::remove_file(place.at("bin/cargo")).unwrap();
    let err = place.run("status").failed();
    assert_eq!(err, "assay needs Rust: npm run pipeline -- doctor\n");
}
