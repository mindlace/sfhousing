//! `assay`, run by scripts/assay: the client of every command, and `serve`, the server it starts.

use std::env;
use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use assay::words::{Command, USAGE, Words, parse, questions};
use assay::{
    Error, Home, KEY_NAME, Request, Result, ServerOptions, Service, Version, WorkerLimits, ask,
    find_node, review_each, score_each, serve, status, stop, version_of,
};
use serde_json::json;
use sfh_evidence::{PhotoWeb, Web};

const IDLE_SECONDS: u64 = 15 * 60;
const CLIENT_WAIT_SECONDS: u64 = 30;
const SAY_AFTER_SECONDS: u64 = 5;
const JOBS: usize = 6;
/// 200 questions with notes between them are a hundredth of this.
const MOST_LIST_BYTES: u64 = 1_000_000;
/// The worker's heap stays small, so that the rest of its memory fits in the limit.
const WORKER_HEAP: &str = "--max-old-space-size=400";

fn main() -> ExitCode {
    let words: Vec<OsString> = env::args_os().skip(1).collect();
    let code = match words.first() {
        Some(first) if first == "serve" => run_server(&words[1..]).map(|()| 0),
        _ => run_client(&words),
    };
    match code {
        Ok(code) => ExitCode::from(u8::try_from(code).unwrap_or(1)),
        Err(why) => {
            // a server that fails has its log for this, which a full disk may refuse
            let _ = writeln!(io::stderr(), "{why}");
            ExitCode::from(2)
        }
    }
}

fn run_client(words: &[OsString]) -> Result<i32> {
    let (worktree, words) = match words {
        [flag, worktree, words @ ..] if flag == "--worktree" => (PathBuf::from(worktree), words),
        _ => return Err(Error::new(USAGE)),
    };
    let words: Vec<String> = words
        .iter()
        .map(|word| word.to_string_lossy().into_owned())
        .collect();
    let home = Home::find()?;
    let version = || version_of(&worktree, &find_node(&worktree)?);
    let request = |version: String| -> Result<Request> {
        Ok(Request {
            version,
            worktree: worktree.clone(),
            cwd: env::current_dir().map_err(Error::new)?,
            words: words.clone(),
            input: None,
            may_repeat: false,
        })
    };
    match words.first().map(String::as_str) {
        Some("status") => {
            // the servers are worth seeing even when this worktree has no version
            let own = version().inspect_err(|why| eprintln!("{why}")).ok();
            status(&home, own.as_ref(), &request(String::new())?)
        }
        Some("stop") => {
            let own = version()?;
            stop(&home, &own, &request(own.0.clone())?)
        }
        _ => match parse(&words).map_err(Error::new)? {
            Words::Help(text) => {
                // whoever reads it may have gone
                let _ = write!(io::stdout(), "{text}");
                Ok(0)
            }
            Words::Asked(asked) => {
                let input = match asked.command {
                    Command::AskEach { .. } => Some(list_of_questions()?),
                    _ => None,
                };
                let own = version()?;
                let request = Request {
                    input,
                    may_repeat: asked.command.may_repeat(),
                    ..request(own.0.clone())?
                };
                match &asked.command {
                    Command::Score(score) if score.is_of_several() => {
                        score_each(&home, &own, &request, score)
                    }
                    Command::Review(review) => {
                        let work = asked.work.as_deref();
                        review_each(&home, &own, &request, review, work, &image_model()?)
                    }
                    Command::Verdict(_) => {
                        // the server may be in another time zone, and lives past midnight
                        let day = chrono::Local::now().format("%F").to_string();
                        let words = [request.words.clone(), vec!["--date".to_owned(), day]];
                        let words = words.concat();
                        ask(&home, &own, &Request { words, ..request })
                    }
                    _ => ask(&home, &own, &request),
                }
            }
        },
    }
}

/// Where a review asks what stands at a place. `SFH_ASSAY_JEV_PORT` is a port of this machine where
/// something stands in for the service, for the tests and the study: a port and no address, so that
/// the pictures go nowhere else. It is told of each time, since it may have been left set.
fn image_model() -> Result<Service> {
    let port = env::var_os("SFH_ASSAY_JEV_PORT")
        .map(|port| number(&port, "SFH_ASSAY_JEV_PORT"))
        .transpose()?;
    if let Some(port) = port {
        let _ = writeln!(
            io::stderr(),
            "SFH_ASSAY_JEV_PORT is set: port {port} of this machine answers what stands at a \
             place, not Jev"
        );
    }
    Ok(Service::new(env::var(KEY_NAME).ok(), port))
}

/// Standard input to its end. Refused here, before any server is asked, when it is no list to answer.
fn list_of_questions() -> Result<String> {
    let mut bytes = Vec::new();
    let mut input = io::stdin().take(MOST_LIST_BYTES + 1);
    input.read_to_end(&mut bytes).map_err(Error::new)?;
    if bytes.len() as u64 > MOST_LIST_BYTES {
        let most = MOST_LIST_BYTES / 1_000;
        return Err(Error::new(format!(
            "a list of questions has {most} KB at most"
        )));
    }
    let list = String::from_utf8_lossy(&bytes).into_owned();
    questions(&list).map_err(Error::new)?;
    Ok(list)
}

/// `serve --version <version> --node <path> [--idle <seconds>] [--client-wait <seconds>]`: only the
/// client starts this, from the version's folder. The tests give the seconds.
fn run_server(words: &[OsString]) -> Result<()> {
    let (mut version, mut node) = (None, None);
    let (mut idle, mut client_wait) = (IDLE_SECONDS, CLIENT_WAIT_SECONDS);
    for pair in words.chunks(2) {
        match pair {
            [flag, value] if flag == "--version" => {
                version = Some(Version(value.to_string_lossy().into_owned()));
            }
            [flag, value] if flag == "--node" => node = Some(value),
            [flag, value] if flag == "--idle" => {
                idle = number(value, "--idle")?;
            }
            [flag, value] if flag == "--client-wait" => {
                client_wait = number(value, "--client-wait")?;
            }
            _ => return Err(Error::new(USAGE)),
        }
    }
    let (Some(version), Some(node)) = (version, node) else {
        return Err(Error::new(USAGE));
    };
    let home = Home::find()?;
    let jobs = match env::var_os("SFH_ASSAY_JOBS") {
        Some(value) => number(&value, "SFH_ASSAY_JOBS")?,
        None => JOBS,
    };
    if jobs == 0 {
        return Err(Error::new("SFH_ASSAY_JOBS is 0: no job could ever run"));
    }
    let code = home.version_dir(&version).join("code");
    let options = json!({
        "lockPath": code.join("pipeline/sources.lock.json"),
        "rawDir": home.cache().join("raw"),
        "byName": false,
        "cityDir": home.city(),
        "repoRoot": code,
        "keptDir": home.cache().join("kept"),
        "startedBy": std::process::id(),
    })
    .to_string();
    serve(ServerOptions {
        worker: module(node, &code, "worker.ts", &options, Some(WORKER_HEAP)),
        city: module(node, &code, "city.ts", &options, None),
        version,
        idle: Duration::from_secs(idle),
        client_wait: Duration::from_secs(client_wait),
        say_after: Duration::from_secs(SAY_AFTER_SECONDS),
        limits: WorkerLimits::default(),
        jobs,
        survey: home.cache().join("ept"),
        survey_fetch: Arc::new(Web),
        imagery: home.cache().join("imagery"),
        photo_fetch: Arc::new(PhotoWeb),
        home,
    })
}

/// The command that runs a module of the version's code, in one process: the `tsx` command is two.
/// It is started in the code's folder, where Node finds tsx.
fn module(
    node: &OsString,
    code: &Path,
    name: &str,
    options: &str,
    heap: Option<&str>,
) -> Vec<OsString> {
    let mut words = vec![node.clone()];
    words.extend(heap.map(OsString::from));
    words.extend(["--import", "tsx"].map(OsString::from));
    words.push(code.join("pipeline/assayer").join(name).into());
    words.extend(["--options", options].map(OsString::from));
    words
}

fn number<T: std::str::FromStr>(value: &OsString, name: &str) -> Result<T> {
    value
        .to_str()
        .and_then(|text| text.parse().ok())
        .ok_or_else(|| Error::new(format!("{name} is not a number: {}", value.display())))
}
