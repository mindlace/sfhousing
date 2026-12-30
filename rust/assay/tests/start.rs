//! `scripts/assay` on a small made tree: the program it builds, and the servers that start and end.
//! Everything is as in use but two programs, which are short scripts here: `cargo`, which puts the
//! program of this test run where a build would, and `node`, which copies the tree as prepare.ts
//! does and runs the fake worker for the real one. Each test ends the servers it started, by the id
//! in their lock files.

mod common;

use std::collections::BTreeSet;
use std::fs::{self, File, Permissions, TryLockError};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::mpsc::channel;
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use assay::{Home, Reply, Request, Version, ask, read_frame, write_frame};
use common::fake_worker;
use tempfile::TempDir;

const WORKER: &str = "pipeline/assayer/worker.ts";

const CARGO: &str = r#"#!/bin/sh
set -eu
[ "$(basename "$PWD")" = rust ]
echo "$@" >> "$HOME/builds"
env >> "$HOME/seen-by-children"
[ "$6" = --target-dir ]
mkdir -p "$7/release"
rm -f "$7/release/assay"
cp "$HOME/program" "$7/release/assay"
[ ! -e "$HOME/edit-in-build" ] || echo '// more' >> "$HOME/tree/rust/assay/src/main.rs"
"#;

// node --import tsx <prepare.ts> <worktree> <folder> <version>
const NODE: &str = r#"#!/bin/sh
set -eu
case "$*" in
  *worker.ts*) env >> "$HOME/seen-by-workers"; exec "$(cat "$HOME/real-node")" "$HOME/fake-worker.mjs" ;;
  *city.ts*) echo "$HOME/city"; exit ;;
esac
[ "$3" = "$4/pipeline/assayer/prepare.ts" ]
echo "$6" >> "$HOME/copies"
env >> "$HOME/seen-by-children"
cd "$4"
[ ! -e "$HOME/edit-in-copy" ] || echo '// more' >> pipeline/assayer/worker.ts
for path in pipeline/assayer/inputs.txt $(cat pipeline/assayer/inputs.txt); do
  mkdir -p "$(dirname "$5/code/$path")"
  cp -R "$path" "$5/code/$path"
done
rm -rf "$5/code/rust/target"
"#;

/// How long a test waits for what is about to happen before it fails.
const PATIENCE: Duration = Duration::from_secs(20);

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
        let [node, fake] = fake_worker().try_into().unwrap();
        place.write("real-node", node.to_str().unwrap());
        // it reads the golden box from where it lies
        let fake = format!("import {:?};\n", fake.to_str().unwrap());
        place.write("fake-worker.mjs", &fake);
        place
    }

    /// The id of the worktree's server, which is started for a command when there is none.
    fn server(&self) -> BTreeSet<String> {
        assert_eq!(self.run("list").ok(), "0 to model\n");
        let status = self.run("status").ok();
        let own = status
            .lines()
            .find(|line| line.ends_with("(this worktree's)"));
        pids(own.unwrap_or_else(|| panic!("{status}")))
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

    fn spawn(&self, word: &str) -> Child {
        let mut command = self.command(word);
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        command.spawn().unwrap()
    }

    /// The keys that have a program.
    fn programs(&self) -> Vec<String> {
        let Ok(entries) = fs::read_dir(self.at("cache/assayer/programs")) else {
            return Vec::new();
        };
        entries
            .map(|entry| entry.unwrap())
            .filter(|entry| entry.path().join("assay").exists())
            .map(|entry| entry.file_name().into_string().unwrap())
            .collect()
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
    signal("-KILL", pid);
}

fn signal(name: &str, pid: &str) {
    assert!(pid.parse::<u32>().is_ok_and(|pid| pid > 1), "{pid:?}");
    let _ = Command::new("kill").args([name, pid]).status();
}

fn is_held(lock: &Path) -> bool {
    File::open(lock).is_ok_and(|lock| matches!(lock.try_lock(), Err(TryLockError::WouldBlock)))
}

fn wait_until(is_so: impl Fn() -> bool) {
    let started = Instant::now();
    while !is_so() {
        assert!(started.elapsed() < PATIENCE, "it did not come to be");
        thread::sleep(Duration::from_millis(5));
    }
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
    let clients: Vec<_> = (0..8).map(|_| place.spawn("list")).collect();
    let answers: String = clients
        .into_iter()
        .map(|client| Said::of(client.wait_with_output().unwrap()).ok())
        .collect();
    assert_eq!(answers, "0 to model\n".repeat(8));
    let status = place.run("status").ok();
    assert_eq!(status.lines().count(), 1, "{status}");
    assert_eq!(pids(&status).len(), 1, "{status}");
    assert!(status.contains("0 running  0 waiting"), "{status}");
    assert!(!status.contains("? MB"), "{status}");
    assert_eq!(place.lines("copies"), 1);
}

#[test]
fn an_uncommitted_edit_gets_another_server() {
    let place = Place::new();
    let first = place.server();
    place.write(&format!("tree/{WORKER}"), "answer(1);\n");
    let second = place.server();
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
    assert_eq!(place.server(), first);
    assert_eq!(place.lines("copies"), 2);
}

#[test]
fn a_killed_server_is_started_again_once() {
    let place = Place::new();
    let first = place.server();
    kill(first.first().unwrap());
    let second = place.server();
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
    // as a server does, so that `Place` finds it when its client fails first
    let mut lock = File::create(Path::new(&socket).with_file_name("server.lock")).unwrap();
    lock.try_lock().unwrap();
    writeln!(lock, "{}", std::process::id()).unwrap();
    let _ = fs::remove_file(&socket);
    let listener = UnixListener::bind(&socket).unwrap();
    println!("\nready");
    let (mut client, _) = listener.accept().unwrap();
    let _ = read_frame::<Request>(&mut client);
    eprintln!("dying");
    std::process::exit(1);
}

/// A place whose version has the program above for its server, and that version.
fn place_of_dying_server() -> (Place, String) {
    let place = Place::new();
    place.run("list").ok();
    place.run("stop").ok();
    let version = place.version();
    let program = format!(
        "#!/bin/sh\nDYING_SERVER_SOCKET='{}' exec '{}' --exact dying_server --ignored --nocapture\n",
        place.in_version(&version, "socket").display(),
        std::env::current_exe().unwrap().display()
    );
    place.write_program(&format!("cache/assayer/{version}/assay"), &program);
    (place, version)
}

#[test]
fn the_dying_server_ends_with_its_place_when_no_client_comes() {
    let (place, version) = place_of_dying_server();
    let mut server = Command::new(place.in_version(&version, "assay"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let said = BufReader::new(server.stdout.take().unwrap());
    let listens = said.lines().any(|line| line.unwrap() == "ready");
    assert!(listens);
    drop(place);
    assert_eq!(server.wait().unwrap().signal(), Some(9));
}

#[test]
fn a_request_that_may_not_be_sent_again_is_sent_once() {
    let (place, version) = place_of_dying_server();
    let home = Home {
        root: place.at("cache/assayer"),
    };
    let request = Request {
        version: version.clone(),
        worktree: place.at("tree"),
        cwd: place.at("tree"),
        words: vec!["score".into()],
        input: None,
        may_repeat: false,
    };
    let error = ask(&home, &Version(version.clone()), &request).unwrap_err();
    let log = place.in_version(&version, "server.log");
    let error = error.to_string();
    assert!(error.contains("ended while it worked"), "{error}");
    assert!(error.contains(log.to_str().unwrap()), "{error}");
    let said = fs::read_to_string(log).unwrap();
    assert_eq!(said.matches("dying").count(), 1, "{said}");
}

#[test]
fn a_server_that_dies_twice_is_an_error() {
    let (place, version) = place_of_dying_server();
    let log = place.in_version(&version, "server.log");
    let err = place.run("list").failed();
    assert!(err.contains("ended twice"), "{err}");
    assert!(err.contains(log.to_str().unwrap()), "{err}");
    let said = fs::read_to_string(log).unwrap();
    assert_eq!(said.matches("dying").count(), 2, "{said}");
}

#[test]
fn a_server_that_cannot_start_is_an_error_and_sees_no_key() {
    let place = Place::new();
    place.run("list").ok();
    place.run("stop").ok();
    let version = place.version();
    place.write_program(
        &format!("cache/assayer/{version}/assay"),
        "#!/bin/sh\nenv >&2\nexit 7\n",
    );
    let mut command = place.command("list");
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

/// A review is run with the key of the image model, and it is the client alone that asks it.
#[test]
fn no_program_that_a_client_with_a_key_starts_has_the_key() {
    let place = Place::new();
    let mut command = place.command("list");
    command.env("TYPESAFE_API_KEY", "secret");
    Said::of(command.output().unwrap()).ok();
    for (file, programs) in [("seen-by-children", 2), ("seen-by-workers", 1)] {
        let seen = fs::read_to_string(place.at(file)).unwrap_or_else(|_| panic!("no {file}"));
        // the build and the copy; the worker
        let paths = seen.lines().filter(|line| line.starts_with("PATH="));
        assert_eq!(paths.count(), programs, "{file}: {seen}");
        assert!(!seen.contains("secret"), "{file}: {seen}");
        assert!(!seen.contains("TYPESAFE"), "{file}: {seen}");
    }
}

/// The script starts programs of its own before the client: those too have no use for the key.
#[test]
fn of_what_the_script_starts_the_client_alone_has_the_key() {
    let place = Place::new();
    place.write_program("program", "#!/bin/sh\nenv > \"$HOME/seen-by-client\"\n");
    let mut stubs = 0;
    for name in [
        "find",
        "sort",
        "xargs",
        "sha256sum",
        "shasum",
        "readlink",
        "mkdir",
        "chmod",
        "cp",
        "mv",
        "rm",
        "flock",
        "lockf",
    ] {
        let folders = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
        let own = folders.map(|folder| Path::new(folder).join(name));
        if let Some(own) = own.iter().find(|own| own.exists()) {
            let own = own.display();
            let stub = format!("#!/bin/sh\nenv >> \"$HOME/seen-by-tools\"\nexec {own} \"$@\"\n");
            place.write_program(&format!("bin/{name}"), &stub);
            stubs += 1;
        }
    }
    assert!(stubs > 8);
    symlink("assay", place.at("tree/scripts/link")).unwrap();
    // to build, and then with the program there
    for _ in 0..2 {
        let mut command = Command::new(place.at("tree/scripts/link"));
        place.set_env(&mut command);
        command.env("TYPESAFE_API_KEY", "secret").arg("list");
        Said::of(command.output().unwrap()).ok();
        let client = fs::read_to_string(place.at("seen-by-client")).unwrap();
        let key: Vec<&str> = client
            .lines()
            .filter(|line| line.contains("secret"))
            .collect();
        assert_eq!(key, ["TYPESAFE_API_KEY=secret"]);
        fs::remove_file(place.at("seen-by-client")).unwrap();
    }
    for file in ["seen-by-tools", "seen-by-children"] {
        let seen = fs::read_to_string(place.at(file)).unwrap();
        assert!(seen.contains("PATH="));
        assert!(!seen.contains("secret"), "{file}: {seen}");
    }
    // without one there is none
    Said::of(place.command("list").output().unwrap()).ok();
    let client = fs::read_to_string(place.at("seen-by-client")).unwrap();
    assert!(!client.contains("TYPESAFE"), "{client}");
}

#[test]
fn an_idle_server_ends_and_leaves_no_socket() {
    let place = Place::new();
    place.run("list").ok();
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
    let pid = place.server();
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
    place.run("list").ok();
    let version = place.version();
    assert_eq!(place.mode(&version, "socket"), 0o600);
    assert_eq!(place.mode(&version, ""), 0o700);
}

#[test]
fn a_server_refuses_another_versions_request() {
    let place = Place::new();
    place.run("list").ok();
    let version = place.version();
    let mut server = UnixStream::connect(place.in_version(&version, "socket")).unwrap();
    let request = Request {
        version: "0123456789abcdef".into(),
        worktree: place.at("tree"),
        cwd: place.at("tree"),
        words: vec!["stop".into()],
        input: None,
        may_repeat: false,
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
    let pid = place.server();
    let socket = place.in_version(&place.version(), "socket");
    drop(UnixStream::connect(&socket).unwrap());
    let mut nonsense = UnixStream::connect(&socket).unwrap();
    nonsense.write_all(b"\x02\0\0\0\0\0\0\0no").unwrap();
    let mut answer = Vec::new();
    nonsense.read_to_end(&mut answer).unwrap();
    assert_eq!(answer, b"");
    assert_eq!(place.server(), pid);
}

#[test]
fn a_folder_left_half_made_is_made_again() {
    let place = Place::new();
    place.run("list").ok();
    place.run("stop").ok();
    let version = place.version();
    fs::remove_file(place.in_version(&version, "ready")).unwrap();
    fs::remove_file(place.in_version(&version, "assay")).unwrap();
    place.write(&format!("cache/assayer/{version}.partial/code/junk"), "");
    place.run("list").ok();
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
    let err = place.run("list").failed();
    assert!(
        err.contains("the tools changed while they were copied: run it again"),
        "{err}"
    );
    assert_eq!(place.versions(), Vec::<String>::new());
    fs::remove_file(place.at("edit-in-copy")).unwrap();
    place.run("list").ok();
}

#[test]
fn a_program_of_older_code_starts_no_server() {
    let place = Place::new();
    place.run("status").ok();
    let [program] = place.programs().try_into().unwrap();
    let program = place.at(&format!("cache/assayer/programs/{program}/assay"));
    // as when rust/ is edited between the script's look at it and the program's
    place.write("tree/rust/assay/src/more.rs", "");
    let mut client = Command::new(program);
    place.set_env(&mut client);
    client.arg("--worktree").arg(place.at("tree")).arg("list");
    let err = Said::of(client.output().unwrap()).failed();
    assert!(err.contains("the tools changed"), "{err}");
    assert_eq!(place.versions(), Vec::<String>::new());
}

#[test]
fn a_server_that_hangs_is_said_and_waited_for() {
    let place = Place::new();
    let pid = place.server();
    let [pid] = Vec::from_iter(pid).try_into().unwrap();
    signal("-STOP", &pid);
    let clients = ["list", "stop"].map(|word| {
        let mut client = place.spawn(word);
        let err = BufReader::new(client.stderr.take().unwrap());
        let (tell, told) = channel();
        // the thread ends with the client
        thread::spawn(move || tell.send(err.lines().next()));
        (client, told)
    });
    let said = clients
        .each_ref()
        .map(|(_, told)| told.recv_timeout(PATIENCE));
    signal("-CONT", &pid);
    let log = place.in_version(&place.version(), "server.log");
    for said in said {
        let line = said.expect("a word about the wait").unwrap().unwrap();
        assert!(
            line.contains(&format!("waiting for the server, pid {pid}")),
            "{line}"
        );
        assert!(line.contains(log.to_str().unwrap()), "{line}");
    }
    for (client, _) in clients {
        Said::of(client.wait_with_output().unwrap()).ok();
    }
}

#[test]
fn an_ending_server_holds_up_no_other_version() {
    let place = Place::new();
    place.run("list").ok();
    let first = place.version();
    let pid = fs::read_to_string(place.in_version(&first, "server.lock")).unwrap();
    let socket = place.in_version(&first, "socket");
    let silent = UnixStream::connect(&socket).unwrap();
    let stop = place.spawn("stop");
    wait_until(|| !socket.exists());
    // this one waits for the ending server, with its version's start lock
    let same = place.spawn("list");
    wait_until(|| is_held(&place.at(&format!("cache/assayer/locks/{first}"))));

    place.write(&format!("tree/{WORKER}"), "answer(1);\n");
    place.run("list").ok();
    // still the first server's: the client that waits has started no other
    let lock = place.in_version(&first, "server.lock");
    assert!(is_held(&lock));
    assert_eq!(fs::read_to_string(&lock).unwrap(), pid);

    drop(silent);
    for client in [stop, same] {
        Said::of(client.wait_with_output().unwrap()).ok();
    }
    assert_eq!(place.run("status").ok().lines().count(), 2);
}

#[test]
fn a_client_that_sends_byte_by_byte_does_not_keep_a_server() {
    let place = Place::new();
    place.run("list").ok();
    place.run("stop").ok();
    let version = place.version();
    let mut server = Command::new(place.in_version(&version, "assay"));
    place.set_env(&mut server);
    let mut server = server
        .args(["serve", "--version", &version, "--idle", "1"])
        .args(["--client-wait", "1", "--node", "/bin/sh"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut ready = String::new();
    let mut said = BufReader::new(server.stdout.take().unwrap());
    said.read_line(&mut ready).unwrap();
    assert_eq!(ready, "ready\n");
    let mut slow = UnixStream::connect(place.in_version(&version, "socket")).unwrap();
    // a frame of 4 GB, a byte at a time for as long as the server takes them
    slow.write_all(&[0xff; 8]).unwrap();
    thread::spawn(move || {
        while slow.write_all(b" ").is_ok() {
            thread::sleep(Duration::from_millis(20));
        }
    });
    let (tell, told) = channel();
    thread::spawn(move || tell.send(server.wait()));
    let ended = told.recv_timeout(PATIENCE).expect("the server to end");
    assert!(ended.unwrap().success());
}

#[test]
fn the_folder_of_all_versions_is_this_users_alone() {
    let place = Place::new();
    let assayer = place.at("cache/assayer");
    fs::create_dir_all(&assayer).unwrap();
    fs::set_permissions(&assayer, Permissions::from_mode(0o777)).unwrap();
    let mode = || fs::metadata(&assayer).unwrap().permissions().mode() & 0o777;
    place.run("status").ok(); // builds the program
    assert_eq!(mode(), 0o700);
    fs::set_permissions(&assayer, Permissions::from_mode(0o755)).unwrap();
    place.run("list").ok();
    assert_eq!(mode(), 0o700);
}

#[test]
fn a_version_that_another_client_is_starting_is_not_cleared() {
    let place = Place::new();
    place.write("cache/assayer/00000000000000aa/code/file", "");
    let lock = place.at("cache/assayer/locks/00000000000000aa");
    place.write("cache/assayer/locks/00000000000000aa", "");
    let starting = File::open(lock).unwrap();
    starting.lock().unwrap();
    place.run("list").ok();
    assert!(place.at("cache/assayer/00000000000000aa").exists());
    drop(starting);
    place.write(&format!("tree/{WORKER}"), "answer(1);\n");
    place.run("list").ok();
    assert!(!place.at("cache/assayer/00000000000000aa").exists());
}

#[test]
fn versions_nobody_calls_are_cleared_and_nothing_else() {
    let place = Place::new();
    place.run("list").ok();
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
    place.run("list").ok();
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

fn set_age(path: &Path, days: u64) {
    let then = SystemTime::now() - Duration::from_secs(days * 24 * 60 * 60);
    File::open(path).unwrap().set_modified(then).unwrap();
}

/// The id of a process that has ended.
fn ended_pid() -> u32 {
    let mut child = Command::new("true").spawn().unwrap();
    child.wait().unwrap();
    child.id()
}

#[test]
fn programs_and_leftovers_that_nobody_uses_are_cleared() {
    let place = Place::new();
    place.run("list").ok();
    let [used] = place.programs().try_into().unwrap();
    let assayer = place.at("cache/assayer");
    let program = |key: &str| assayer.join("programs").join(key);
    // its version is called to this day, however old it is
    set_age(&program(&used).join("assay"), 40);

    let is_new = || {
        let program = fs::metadata(program(&used).join("assay")).unwrap();
        program.modified().unwrap().elapsed().unwrap() < Duration::from_secs(24 * 60 * 60)
    };
    assert!(!is_new());

    let keys = ["a", "b", "c"].map(|digit| digit.repeat(64));
    let [old, new, building] = keys.each_ref().map(|key| program(key));
    for folder in [&old, &new, &building] {
        fs::create_dir_all(folder).unwrap();
        fs::write(folder.join("assay"), "").unwrap();
        fs::write(folder.join("lock"), "").unwrap();
    }
    set_age(&old.join("assay"), 15);
    set_age(&new.join("assay"), 13);
    // what a killed build left, one that goes on with the lock and one that goes on without
    let dead = new.join(format!("build.{}", ended_pid()));
    let alone = new.join(format!("build.{}", std::process::id()));
    let locked = building.join(format!("build.{}", ended_pid()));
    for folder in [&dead, &alone, &locked] {
        fs::create_dir_all(folder.join("target")).unwrap();
    }
    let lock = File::open(building.join("lock")).unwrap();
    lock.lock().unwrap();

    let partial = |digit: &str| assayer.join(format!("{}.partial", digit.repeat(16)));
    for (digit, days) in [("d", 15), ("e", 13), ("f", 15)] {
        fs::create_dir_all(partial(digit).join("code")).unwrap();
        set_age(&partial(digit), days);
    }
    // another client makes this one now
    let making = File::create(assayer.join("locks").join("f".repeat(16))).unwrap();
    making.lock().unwrap();
    let other = assayer.join("city.partial");
    fs::create_dir_all(&other).unwrap();
    set_age(&other, 15);

    place.write(&format!("tree/{WORKER}"), "answer(1);\n");
    place.run("list").ok();
    // no other client clears it while a version is made with it
    assert!(is_new());
    // the lock stays: whoever waits for it would hold one that nobody else sees
    assert!(!old.join("assay").exists() && old.join("lock").exists());
    assert!(new.join("assay").exists());
    assert!(!dead.exists() && alone.exists() && locked.exists());
    assert!(!partial("d").exists() && partial("e").exists() && partial("f").exists());
    assert!(other.exists());
}

#[test]
fn a_client_whose_answer_was_cut_is_told_what_is_true() {
    let place = Place::new();
    place.run("list").ok();
    place.run("stop").ok();
    let version = place.version();
    let home = Home {
        root: place.at("cache/assayer"),
    };
    let socket = place.in_version(&version, "socket");
    let listener = UnixListener::bind(&socket).unwrap();
    // a server that lives, and lets each client go in the middle of its answer
    thread::spawn(move || {
        for client in listener.incoming() {
            let mut client = client.unwrap();
            if let Ok(Some(_)) = read_frame::<Request>(&mut client) {
                client.write_all(b"\x40\0\0\0\0\0\0\0{\"Done").unwrap();
            }
        }
    });
    for may_repeat in [false, true] {
        let request = Request {
            version: version.clone(),
            worktree: place.at("tree"),
            cwd: place.at("tree"),
            words: vec!["score".into()],
            input: None,
            may_repeat,
        };
        let error = ask(&home, &Version(version.clone()), &request).unwrap_err();
        let error = error.to_string();
        assert!(error.contains("let this client go"), "{error}");
        assert!(!error.contains("the server ended"), "{error}");
    }
}

#[test]
fn a_cache_too_deep_for_a_socket_is_an_error_that_says_so() {
    let place = Place::new();
    let mut command = place.command("list");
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
fn a_build_says_only_that_it_builds_until_it_fails() {
    let building = "building the assayer (about a minute, once for this code)\n";
    let talks = "i=0\nwhile [ $i -lt 200 ]; do i=$((i + 1)); echo \"line $i.\" >&2; done\n";
    let place = Place::new();
    place.write_program("bin/cargo", &format!("{CARGO}{talks}"));
    let first = place.run("status");
    assert_eq!(first.err, building);
    first.ok();

    let place = Place::new();
    place.write_program("bin/cargo", &format!("#!/bin/sh\n{talks}exit 101\n"));
    let err = place.run("status").failed();
    assert!(err.starts_with(building), "{err}");
    assert!(
        err.contains("line 200.\n") && !err.contains("line 100.\n"),
        "{err}"
    );
}

#[test]
fn eight_clients_at_once_build_one_program() {
    let place = Place::new();
    let clients: Vec<_> = (0..8).map(|_| place.spawn("status")).collect();
    for client in clients {
        Said::of(client.wait_with_output().unwrap()).ok();
    }
    assert_eq!(place.lines("builds"), 1);
    assert_eq!(place.programs().len(), 1);
}

#[test]
fn an_edit_while_the_program_is_built_starts_no_server() {
    let place = Place::new();
    place.write("edit-in-build", "");
    let err = place.run("list").failed();
    assert!(err.contains("the tools changed"), "{err}");
    assert_eq!(place.versions(), Vec::<String>::new());
}

#[test]
fn an_edit_while_the_code_is_copied_for_the_build_stops_it() {
    let place = Place::new();
    // the copy is the script's first use of `cp`
    let cp =
        "#!/bin/sh\necho '// more' >> \"$HOME/tree/rust/assay/src/main.rs\"\nexec /bin/cp \"$@\"\n";
    place.write_program("bin/cp", cp);
    let err = place.run("status").failed();
    assert!(
        err.contains("the tools changed while they were copied: run it again"),
        "{err}"
    );
    assert_eq!(place.lines("builds"), 0);
    assert_eq!(place.programs(), Vec::<String>::new());
}

/// The place's `bin/` with links to the system's programs but for those named: all the script has.
fn system_without(place: &Place, left_out: &[&str]) -> PathBuf {
    let folder = place.at("system");
    fs::create_dir_all(&folder).unwrap();
    for from in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
        for entry in fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name();
            if !left_out.iter().any(|left| name == *left) {
                let _ = symlink(entry.path(), folder.join(name));
            }
        }
    }
    folder
}

#[test]
fn without_a_lock_clients_leave_each_others_builds_alone() {
    let place = Place::new();
    let system = system_without(&place, &["flock", "lockf"]);
    // the first build goes on once the second has begun, and needs its own files still
    let waits =
        "while [ $(wc -l < \"$HOME/builds\") -lt 2 ]; do sleep 0.01; done\n[ -e Cargo.toml ]\n";
    let after = "echo \"$@\" >> \"$HOME/builds\"\n";
    place.write_program(
        "bin/cargo",
        &CARGO.replace(after, &format!("{after}{waits}")),
    );
    let path = format!("{}:{}", place.at("bin").display(), system.display());
    let clients = [0, 1].map(|before| {
        wait_until(|| place.lines("builds") == before);
        let mut command = place.command("status");
        command
            .env("PATH", &path)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command.spawn().unwrap()
    });
    for client in clients {
        Said::of(client.wait_with_output().unwrap()).ok();
    }
    assert_eq!(place.lines("builds"), 2);
}

#[test]
fn a_program_of_the_script_that_fails_stops_it() {
    // each gives a part of what it should, and then fails
    for (name, does) in [
        ("find", "/usr/bin/find \"$@\" | head -c 20\nexit 1"),
        ("sort", "/usr/bin/sort \"$@\"\nexit 1"),
        ("xargs", "/usr/bin/xargs \"$@\"\nexit 123"),
        ("sha256sum", "echo 0000  -\nexit 1"),
        ("sha256sum", "exit 0"),
    ] {
        let place = Place::new();
        place.write_program(&format!("bin/{name}"), &format!("#!/bin/sh\n{does}\n"));
        let err = place.run("status").failed();
        assert!(
            err.contains("the assayer's code could not be read"),
            "{name}: {err}"
        );
        assert_eq!(place.lines("builds"), 0, "{name}");
        assert_eq!(place.programs(), Vec::<String>::new());
    }
}

/// A `rust/` that cargo itself builds, whose program prints `word`.
fn write_crate(place: &Place, word: &str) {
    place.write(
        "tree/rust/Cargo.toml",
        "[workspace]\nresolver = \"3\"\nmembers = [\"assay\"]\n",
    );
    place.write(
        "tree/rust/Cargo.lock",
        "version = 4\n\n[[package]]\nname = \"assay\"\nversion = \"0.1.0\"\n",
    );
    place.write(
        "tree/rust/assay/Cargo.toml",
        "[package]\nname = \"assay\"\nversion = \"0.1.0\"\nedition = \"2024\"\n",
    );
    let main = format!("fn main() {{ println!(\"{word}\"); }}\n");
    place.write("tree/rust/assay/src/main.rs", &main);
}

#[test]
fn a_file_put_back_with_its_older_time_is_built_as_it_is() {
    let place = Place::new();
    let cargo = Path::new(env!("CARGO"));
    let cargo_only = format!(
        "#!/bin/sh\nPATH='{}':$PATH exec '{}' \"$@\"\n",
        cargo.parent().unwrap().display(),
        cargo.display()
    );
    place.write_program("bin/cargo", &cargo_only);
    write_crate(&place, "ONE");
    let main = place.at("tree/rust/assay/src/main.rs");
    let kept = place.at("kept.rs");
    // `rename` keeps the file's time, which is older than the build of the edit
    fs::rename(&main, &kept).unwrap();
    write_crate(&place, "TWO");
    assert_eq!(place.run("status").ok(), "TWO\n");
    fs::rename(&kept, &main).unwrap();
    assert_eq!(place.run("status").ok(), "ONE\n");
    assert_eq!(place.run("status").ok(), "ONE\n");
}

#[test]
fn a_build_of_other_code_meanwhile_is_not_taken_for_this_one() {
    let place = Place::new();
    // The program is its source, a script. While the first is built, the tree is edited, built in
    // whole and put back.
    let cargo = r#"#!/bin/sh
set -eu
mkdir -p "$7/release"
rm -f "$7/release/assay"
cp assay/src/main.rs "$7/release/assay"
chmod +x "$7/release/assay"
main=$HOME/tree/rust/assay/src/main.rs
if [ ! -e "$HOME/meanwhile" ]; then
  mv "$main" "$HOME/meanwhile"
  printf '#!/bin/sh
echo TWO
' > "$main"
  "$HOME/tree/scripts/assay" status > "$HOME/other"
  mv "$HOME/meanwhile" "$main"
  touch "$HOME/meanwhile"
fi
"#;
    place.write_program("bin/cargo", cargo);
    place.write("tree/rust/assay/src/main.rs", "#!/bin/sh\necho ONE\n");
    assert_eq!(place.run("status").ok(), "ONE\n");
    assert_eq!(fs::read_to_string(place.at("other")).unwrap(), "TWO\n");
}

#[test]
fn a_build_leaves_only_the_program() {
    let place = Place::new();
    place.run("status").ok();
    let [program] = place.programs().try_into().unwrap();
    let names = fs::read_dir(place.at(&format!("cache/assayer/programs/{program}"))).unwrap();
    let mut names: Vec<_> = names.map(|entry| entry.unwrap().file_name()).collect();
    names.sort();
    assert_eq!(names, ["assay", "lock"]);
    assert!(!place.at("tree/rust/target").exists());
}

#[test]
fn it_runs_through_links_and_with_a_cdpath() {
    let place = Place::new();
    fs::create_dir_all(place.at("links/deep")).unwrap();
    symlink("../tree/scripts/assay", place.at("links/relative")).unwrap();
    symlink(place.at("links/relative"), place.at("links/deep/twice")).unwrap();
    symlink(place.at("tree/scripts"), place.at("links/folder")).unwrap();
    // a folder that `cd` finds first by CDPATH, and says so
    fs::create_dir_all(place.at("other/tree/scripts")).unwrap();
    place.run("status").ok();
    for (from, script) in [
        ("links", "./relative"),
        ("links/deep", "./twice"),
        ("links", "folder/assay"),
        (".", "tree/scripts/assay"),
        ("tree/scripts", "./assay"),
    ] {
        let mut command = Command::new("/bin/sh");
        place.set_env(&mut command);
        command
            .current_dir(place.at(from))
            .env("CDPATH", place.at("other"))
            .args([script, "status"]);
        let said = Said::of(command.output().unwrap());
        assert_eq!(said.err, "", "{script}");
        assert_eq!(said.ok(), "no server is running\n", "{script}");
    }
}

#[test]
fn links_in_the_code_count_as_what_they_lead_to() {
    let place = Place::new();
    place.write("outside/a.rs", "one\n");
    symlink(
        place.at("outside/a.rs"),
        place.at("tree/rust/assay/src/a.rs"),
    )
    .unwrap();
    symlink(place.at("outside"), place.at("tree/rust/assay/more")).unwrap();
    // what an editor leaves beside an open file
    symlink("me@here.123", place.at("tree/rust/assay/src/.#a.rs")).unwrap();
    let first = place.server();
    assert_eq!(place.lines("builds"), 1);
    fs::remove_file(place.at("tree/rust/assay/src/.#a.rs")).unwrap();
    assert_eq!(place.server(), first);
    place.write("outside/a.rs", "two\n");
    assert_ne!(place.server(), first);
    assert_eq!(place.lines("builds"), 2);
}

#[test]
fn without_cargo_it_says_what_to_run() {
    let place = Place::new();
    fs::remove_file(place.at("bin/cargo")).unwrap();
    let err = place.run("status").failed();
    assert_eq!(err, "assay needs Rust: npm run pipeline -- doctor\n");
}
