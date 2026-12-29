//! Asks Jev, an image model, what stands at a place where the points are higher than the model: a
//! tree is no fault of the model, and a roof is. It is sent the two pictures of the place and the
//! words here, and nothing that tells whose building it is.
//!
//! Only the client asks, since it has the key. The key goes into no text and no file.

use std::collections::BTreeMap;
use std::sync::LazyLock;
use std::thread;
use std::time::Duration;

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use serde::{Deserialize, Serialize};
use ureq::Agent;

/// The least share of the answer that excuses a place.
pub const EXCUSED_FROM: f64 = 0.7;
/// What is no part of a building. The other answers are a roof and open ground.
pub const EXCUSING: [&str; 3] = ["tree", "bridge_or_freeway", "crane_ship_or_vehicle"];

const PATH: &str = "/v1/systemone";
const TRIES: usize = 5;
const FIRST_WAIT: Duration = Duration::from_secs(1);
const TIMEOUT: Duration = Duration::from_secs(90);
/// Of what the service says of an error.
const MOST_SAID: usize = 300;

/// The question as it was tested, in its order: an answer may hang on the order of the choices. The
/// two ids stand for the pictures, whose bytes follow it.
const QUESTION: &str = r#"{
  "model": "jev-1.16.0",
  "state": {
    "about": "The same place from straight above, twice. `aerial` is a photo. `survey` is a laser height map: yellow is high, dark blue is low. A red line outlines one area.",
    "aerial": "a0000000-0000-4000-8000-000000000001",
    "survey": "a0000000-0000-4000-8000-000000000002"
  },
  "questions": {
    "what": {
      "type": "choice",
      "instructions": "What fills most of the area inside the red line in `aerial`?",
      "criteria": {
        "tree": "Tree leaves or branches, seen from above.",
        "roof": "A roof, roof equipment or another part of a building.",
        "open_ground": "Pavement, a yard, grass or a street.",
        "bridge_or_freeway": "A raised road, ramp or bridge deck.",
        "crane_ship_or_vehicle": "A crane, a ship, a container or vehicles."
      }
    }
  },
  "assets": {
    "a0000000-0000-4000-8000-000000000001": {"type": "image", "format": "png", "data_base64": "@aerial"},
    "a0000000-0000-4000-8000-000000000002": {"type": "image", "format": "png", "data_base64": "@survey"}
  }
}"#;

/// What fills a place, and the share of the answer that is on it, 0 to 1.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Named {
    pub what: String,
    pub share: f64,
}

/// Where Jev is asked, and with which key. It has no `Debug`, which would print the key.
#[derive(Clone)]
pub struct Service {
    pub url: String,
    /// None: nothing is asked.
    pub key: Option<String>,
}

impl Service {
    /// The service itself, or with a port one on this machine that stands in for it.
    pub fn new(key: Option<String>, port: Option<u16>) -> Service {
        let host = port.map_or("https://api.typesafe.ai".to_owned(), |port| {
            format!("http://127.0.0.1:{port}")
        });
        Service {
            url: host + PATH,
            key: key.filter(|key| !key.is_empty()),
        }
    }
}

/// Whether what stands there is no part of a building.
pub fn excuses(named: &Named) -> bool {
    EXCUSING.contains(&named.what.as_str()) && named.share >= EXCUSED_FROM
}

/// What fills the place that is outlined in the two pictures, which are PNG files. `url` is the
/// service's, or a test's own.
pub fn name_patch(url: &str, key: &str, aerial: &[u8], survey: &[u8]) -> Result<Named, String> {
    asked(url, key, &request(aerial, survey), FIRST_WAIT)
}

fn request(aerial: &[u8], survey: &[u8]) -> String {
    let [aerial, survey] = [aerial, survey].map(|picture| BASE64_STANDARD.encode(picture));
    // neither letters of a picture nor the question's words have an @
    QUESTION
        .replace("@aerial", &aerial)
        .replace("@survey", &survey)
}

/// Asks until there is an answer, and waits twice as long after each try that the service was too
/// busy for or the connection was lost in.
fn asked(url: &str, key: &str, body: &str, mut wait: Duration) -> Result<Named, String> {
    let mut tries = 1;
    loop {
        match asked_once(url, key, body) {
            Ok(named) => return Ok(named),
            Err(failed) if failed.may_pass && tries < TRIES => {
                thread::sleep(wait);
                wait *= 2;
                tries += 1;
            }
            Err(failed) => return Err(without_key(&failed.why, key)),
        }
    }
}

struct Failed {
    why: String,
    may_pass: bool,
}

/// It follows no other address, which would get the pictures.
static AGENT: LazyLock<Agent> = LazyLock::new(|| {
    Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .user_agent("assay/1.0")
        .build()
        .new_agent()
});

fn asked_once(url: &str, key: &str, body: &str) -> Result<Named, Failed> {
    let lost = |why: ureq::Error| Failed {
        // what is wrong with the request itself stays wrong
        may_pass: !matches!(why, ureq::Error::Http(_) | ureq::Error::BadUri(_)),
        why: why.to_string(),
    };
    let mut answer = AGENT
        .post(url)
        .header("Authorization", format!("Bearer {key}"))
        .header("Content-Type", "application/json")
        .header("TypeSafe-Danger-Zone-Images", "true")
        .send(body)
        .map_err(lost)?;
    let status = answer.status().as_u16();
    let said = answer.body_mut().read_to_string().map_err(lost)?;
    if status == 200 {
        return read(&said).map_err(|why| Failed {
            why: format!("its answer cannot be read: {why}"),
            may_pass: false,
        });
    }
    Err(Failed {
        why: format!("it answered {status}: {said}"),
        may_pass: [429, 500, 502, 503, 529].contains(&status),
    })
}

fn read(said: &str) -> Result<Named, String> {
    #[derive(Deserialize)]
    struct Answer {
        answers: Answers,
    }
    #[derive(Deserialize)]
    struct Answers {
        what: Choice,
    }
    #[derive(Deserialize)]
    struct Choice {
        choice: String,
        probabilities: BTreeMap<String, f64>,
    }
    let answer: Answer = serde_json::from_str(said).map_err(|why| why.to_string())?;
    let Choice {
        choice,
        probabilities,
    } = answer.answers.what;
    let share = probabilities.get(&choice).copied();
    let share = share.ok_or_else(|| format!("it gives no share for {choice}"))?;
    Ok(Named {
        what: choice,
        share,
    })
}

/// One short line of what went wrong. The key goes before the text is cut, which would leave a part.
fn without_key(why: &str, key: &str) -> String {
    let why = why.replace(key, "(the key)");
    let words: Vec<&str> = why.split_whitespace().collect();
    words.join(" ").chars().take(MOST_SAID).collect()
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread::JoinHandle;

    use serde_json::{Value, json};

    use super::*;

    const KEY: &str = "made-key-0123456789";
    const SOON: Duration = Duration::from_millis(1);

    struct Heard {
        head: String,
        body: String,
    }

    /// Gives the answers in turn, one a connection, then ends with what it was asked. An answer with
    /// no status closes the connection.
    fn service(answers: Vec<(u16, String)>) -> (String, JoinHandle<Vec<Heard>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}{PATH}", listener.local_addr().unwrap());
        let serving = thread::spawn(move || {
            let mut heard = Vec::new();
            for (status, said) in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut head = String::new();
                while !head.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut head).unwrap() > 0);
                }
                let lower = head.to_lowercase();
                let length = lower
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length: "));
                let mut body = vec![0; length.unwrap().parse().unwrap()];
                reader.read_exact(&mut body).unwrap();
                let body = String::from_utf8(body).unwrap();
                heard.push(Heard { head, body });
                if status > 0 {
                    let long = said.len();
                    let head = format!(
                        "HTTP/1.1 {status} So\r\nContent-Length: {long}\r\nConnection: close\r\n\r\n"
                    );
                    stream.write_all((head + &said).as_bytes()).unwrap();
                }
            }
            heard
        });
        (url, serving)
    }

    fn tree(share: f64) -> String {
        json!({ "answers": { "what": {
            "type": "choice", "choice": "tree", "confidence": 0.5,
            "probabilities": { "tree": share, "roof": 1.0 - share }
        } }, "usage": { "input_tokens": 9 } })
        .to_string()
    }

    fn named(what: &str, share: f64) -> Named {
        Named {
            what: what.to_owned(),
            share,
        }
    }

    #[test]
    fn tree_at_0_70_excuses_and_at_0_69_does_not() {
        for (share, is_excused) in [(0.70, true), (0.69, false)] {
            let (url, serving) = service(vec![(200, tree(share))]);
            let found = name_patch(&url, KEY, b"photo", b"heights").unwrap();
            assert_eq!(found, named("tree", share));
            assert_eq!(excuses(&found), is_excused);
            assert_eq!(serving.join().unwrap().len(), 1);
        }
        assert!(excuses(&named("bridge_or_freeway", 0.7)));
        assert!(excuses(&named("crane_ship_or_vehicle", 0.7)));
    }

    #[test]
    fn a_roof_at_1_0_excuses_nothing() {
        assert!(!excuses(&named("roof", 1.0)));
        assert!(!excuses(&named("open_ground", 1.0)));
    }

    #[test]
    fn a_busy_service_is_asked_again_and_a_refusal_is_not() {
        let ask = |url: &str| asked(url, KEY, &request(b"photo", b"heights"), SOON);
        let busy = |status: u16| (status, "busy".to_owned());
        for status in [429, 500, 502, 503, 529, 0] {
            let (url, serving) = service(vec![busy(status), (200, tree(0.9))]);
            assert_eq!(ask(&url), Ok(named("tree", 0.9)), "{status}");
            assert_eq!(serving.join().unwrap().len(), 2);
        }
        let (url, serving) = service(vec![busy(503); 5]);
        let why = ask(&url).unwrap_err();
        assert!(why.contains("503"), "{why}");
        assert_eq!(serving.join().unwrap().len(), 5);
        // a second try would find the listener closed, and so end in another error
        let (url, serving) = service(vec![(400, "no such question".to_owned())]);
        let why = ask(&url).unwrap_err();
        assert!(why.contains("400") && why.contains("no such question"));
        assert_eq!(serving.join().unwrap().len(), 1);
    }

    #[test]
    fn a_request_says_nothing_of_whose_building_it_is() {
        let (url, serving) = service(vec![(200, tree(0.9))]);
        name_patch(&url, KEY, b"photo", b"heights").unwrap();
        let heard = serving.join().unwrap().remove(0);
        let body: Value = serde_json::from_str(&heard.body).unwrap();
        let [photo, heights] = ["aerial", "survey"].map(|name| {
            let id = body["state"][name].as_str().unwrap();
            assert_eq!(id.len(), 36);
            body["assets"][id].clone()
        });
        let picture = |bytes: &[u8]| json!({ "type": "image", "format": "png", "data_base64": BASE64_STANDARD.encode(bytes) });
        assert_eq!(photo, picture(b"photo"));
        assert_eq!(heights, picture(b"heights"));
        // all else is the fixed words, whatever the building
        let others = request(b"other", b"another")
            .replace(
                &BASE64_STANDARD.encode(b"another"),
                &BASE64_STANDARD.encode(b"heights"),
            )
            .replace(
                &BASE64_STANDARD.encode(b"other"),
                &BASE64_STANDARD.encode(b"photo"),
            );
        assert_eq!(others, heard.body);
        assert_eq!(body["model"], "jev-1.16.0");
        let keys: Vec<&String> = body.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["assets", "model", "questions", "state"]);
        // the choices in the order in which they were tested
        let place = |word: &str| heard.body.find(&format!("\"{word}\":")).unwrap();
        let order = [
            "tree",
            "roof",
            "open_ground",
            "bridge_or_freeway",
            "crane_ship_or_vehicle",
        ];
        assert!(order.map(place).is_sorted());

        let head = heard.head.to_lowercase();
        let known = [
            "host",
            "user-agent",
            "accept",
            "accept-encoding",
            "authorization",
            "content-type",
            "content-length",
            "typesafe-danger-zone-images",
        ];
        let names = head
            .lines()
            .skip(1)
            .filter(|line| !line.is_empty())
            .filter_map(|line| line.split(':').next());
        assert!(names.clone().all(|name| known.contains(&name)), "{head}");
        for line in [
            "user-agent: assay/1.0",
            "typesafe-danger-zone-images: true",
            "authorization: bearer made-key-0123456789",
        ] {
            assert!(head.lines().any(|told| told == line), "{line}: {head}");
        }
    }

    #[test]
    fn no_error_holds_the_key() {
        let echo = |status: u16| (status, format!("{} {KEY} is refused", "long ".repeat(57)));
        for (answers, tries) in [(vec![echo(401)], 1), (vec![echo(500); 5], 5)] {
            let (url, serving) = service(answers);
            let why = asked(&url, KEY, "{}", SOON).unwrap_err();
            assert!(why.contains("long"), "{why}");
            // nor a part of it, where the text is cut
            assert!(!why.contains(&KEY[..6]), "{why}");
            assert_eq!(serving.join().unwrap().len(), tries);
        }
        // one that no header can hold
        let why = asked("http://127.0.0.1:1/", "made\nkey", "{}", SOON).unwrap_err();
        assert!(!why.contains("made"), "{why}");
        // an answer that is none
        let (url, serving) = service(vec![(200, format!("{{\"answers\": \"{KEY}\"}}"))]);
        let why = asked(&url, KEY, "{}", SOON).unwrap_err();
        assert!(!why.contains(&KEY[..6]), "{why}");
        serving.join().unwrap();
    }

    #[test]
    fn a_service_on_this_machine_is_named_by_its_port_alone() {
        let own = Service::new(Some(String::new()), Some(4321));
        assert_eq!(own.url, "http://127.0.0.1:4321/v1/systemone");
        assert!(own.key.is_none());
        let real = Service::new(Some(KEY.to_owned()), None);
        assert_eq!(real.url, "https://api.typesafe.ai/v1/systemone");
        assert!(real.key.is_some());
    }
}
