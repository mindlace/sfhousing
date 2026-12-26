use std::fmt;
use std::sync::LazyLock;
use std::time::Duration;

use ureq::Agent;

const TIMEOUT: Duration = Duration::from_secs(120);
const TRIES: usize = 4;

/// Why nothing came of a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    /// The server's answer.
    Status(u16),
    Other(String),
}

impl fmt::Display for FetchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FetchError::Status(status) => write!(f, "the server answered {status}"),
            FetchError::Other(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for FetchError {}

/// Where the files that are not on this machine come from.
pub trait Fetch: Send + Sync {
    fn get(&self, url: &str) -> Result<Vec<u8>, FetchError>;
}

/// The network. A request is tried again after any failure but a 404.
#[derive(Debug, Clone, Copy, Default)]
pub struct Web;

static AGENT: LazyLock<Agent> = LazyLock::new(|| {
    Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        .build()
        .new_agent()
});

impl Fetch for Web {
    fn get(&self, url: &str) -> Result<Vec<u8>, FetchError> {
        let mut tries = 1;
        loop {
            match get_once(url) {
                Err(why) if why != FetchError::Status(404) && tries < TRIES => tries += 1,
                done => return done,
            }
        }
    }
}

fn get_once(url: &str) -> Result<Vec<u8>, FetchError> {
    let other = |error: ureq::Error| match error {
        ureq::Error::StatusCode(status) => FetchError::Status(status),
        error => FetchError::Other(error.to_string()),
    };
    let mut answer = AGENT.get(url).call().map_err(other)?;
    // with_config lifts the 10 MB limit that read_to_vec has by itself
    answer.body_mut().with_config().read_to_vec().map_err(other)
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::thread::{self, JoinHandle};

    use super::*;

    /// Gives the answers in turn, one a connection, then ends with the requests' header lines.
    fn server(answers: Vec<&'static str>) -> (String, JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/n/0-0-0-0.laz", listener.local_addr().unwrap());
        let serving = thread::spawn(move || {
            let mut asked = Vec::new();
            for answer in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let lines = BufReader::new(stream.try_clone().unwrap()).lines();
                let head: Vec<String> = lines
                    .map(|line| line.unwrap())
                    .take_while(|line| !line.is_empty())
                    .collect();
                asked.push(head.join("\n"));
                stream.write_all(answer.as_bytes()).unwrap();
            }
            asked
        });
        (url, serving)
    }

    const BUSY: &str = "HTTP/1.1 503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    const ABSENT: &str = "HTTP/1.1 404 Absent\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    const CUT_SHORT: &str = "HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nfou";
    const WHOLE: &str = "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nfour";

    #[test]
    fn the_fourth_try_may_still_succeed() {
        let (url, serving) = server(vec![BUSY, CUT_SHORT, BUSY, WHOLE]);
        assert_eq!(Web.get(&url).unwrap(), b"four");
        let asked = serving.join().unwrap();
        assert_eq!(asked.len(), 4);
        // a generic client name, and nothing of who asks
        assert!(
            asked[0].to_lowercase().contains("user-agent: ureq/"),
            "{asked:?}"
        );
    }

    #[test]
    fn it_gives_up_after_four_tries() {
        let (url, serving) = server(vec![BUSY; 4]);
        assert!(matches!(Web.get(&url), Err(FetchError::Status(503))));
        assert_eq!(serving.join().unwrap().len(), 4);
    }

    #[test]
    fn what_is_not_there_is_asked_for_once() {
        // a second try would find the listener closed, and so end in another error
        let (url, serving) = server(vec![ABSENT]);
        assert!(matches!(Web.get(&url), Err(FetchError::Status(404))));
        assert_eq!(serving.join().unwrap().len(), 1);
    }
}
