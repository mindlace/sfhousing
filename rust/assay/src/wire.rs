//! The messages between client, server and workers. A frame is the length of the JSON and of the
//! data (two little-endian u32), the JSON, the data: pipeline/assayer/worker.ts has the same.

use std::io::{self, ErrorKind, Read, Write};
use std::path::PathBuf;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

/// What a client asks for. The server refuses a version that is not its own.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Request {
    pub version: String,
    pub worktree: PathBuf,
    pub cwd: PathBuf,
    pub words: Vec<String>,
    /// What the client had on its standard input, for a command that reads it.
    #[serde(default)]
    pub input: Option<String>,
    /// Whether the client may send it again when the server dies before it has answered. Not when
    /// doing the work twice differs from doing it once.
    #[serde(default)]
    pub may_repeat: bool,
}

/// Any number that tell of a wait, then one `Done`.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub enum Reply {
    Waiting {
        seconds: u32,
        ahead: usize,
        why: String,
    },
    /// It waits for the City's photos, of which so many tiles are left to fetch.
    Fetching {
        seconds: u32,
        left: usize,
    },
    Done {
        code: i32,
        out: String,
        err: String,
    },
}

impl Reply {
    /// What whoever waits is told; none at the end.
    pub(crate) fn told(&self) -> Option<String> {
        match self {
            Reply::Waiting {
                seconds,
                ahead,
                why,
            } => Some(format!("waiting for {seconds} s, {ahead} ahead: {why}")),
            Reply::Fetching { seconds, left } => {
                let tiles = if *left == 1 { "tile" } else { "tiles" };
                Some(format!(
                    "waiting for {seconds} s for the City's photo: {left} {tiles} left to fetch"
                ))
            }
            Reply::Done { .. } => None,
        }
    }
}

pub fn write_frame(to: &mut impl Write, message: &impl Serialize, data: &[u8]) -> io::Result<()> {
    let json = serde_json::to_vec(message)?;
    let length = |bytes: &[u8]| {
        u32::try_from(bytes.len())
            .map_err(|_| io::Error::new(ErrorKind::InvalidInput, "over 4 GB in one frame"))
    };
    let mut frame = Vec::with_capacity(8 + json.len() + data.len());
    frame.extend(length(&json)?.to_le_bytes());
    frame.extend(length(data)?.to_le_bytes());
    frame.extend(json);
    frame.extend(data);
    to.write_all(&frame)?;
    to.flush()
}

/// None at a clean end; an end inside a frame is an error.
pub fn read_frame<T: DeserializeOwned>(from: &mut impl Read) -> io::Result<Option<(T, Vec<u8>)>> {
    let head = read_up_to(from, 8)?;
    if head.is_empty() {
        return Ok(None);
    }
    let [a, b, c, d, e, f, g, h] = head[..] else {
        return Err(ErrorKind::UnexpectedEof.into());
    };
    let json = read_whole(from, u32::from_le_bytes([a, b, c, d]))?;
    let data = read_whole(from, u32::from_le_bytes([e, f, g, h]))?;
    // JSON that breaks off would else be told as an end of the stream
    let message =
        serde_json::from_slice(&json).map_err(|why| io::Error::new(ErrorKind::InvalidData, why))?;
    Ok(Some((message, data)))
}

fn read_whole(from: &mut impl Read, wanted: u32) -> io::Result<Vec<u8>> {
    let bytes = read_up_to(from, wanted)?;
    if bytes.len() == wanted as usize {
        Ok(bytes)
    } else {
        Err(ErrorKind::UnexpectedEof.into())
    }
}

/// `wanted` bytes, or as many as there are. Room is taken as the bytes come, not by what a head says.
fn read_up_to(from: &mut impl Read, wanted: u32) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    from.take(wanted.into()).read_to_end(&mut bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_come_back_whole_and_one_cut_off_is_an_error() {
        let waiting = Reply::Waiting {
            seconds: 5,
            ahead: 2,
            why: "Märkte".into(),
        };
        let done = Reply::Done {
            code: 1,
            out: "a\n".into(),
            err: String::new(),
        };
        let mut bytes = Vec::new();
        write_frame(&mut bytes, &waiting, &[1, 2, 3]).unwrap();
        let first = bytes.len();
        write_frame(&mut bytes, &done, &[]).unwrap();

        let mut from = bytes.as_slice();
        assert_eq!(
            read_frame(&mut from).unwrap(),
            Some((waiting, vec![1, 2, 3]))
        );
        assert_eq!(read_frame(&mut from).unwrap(), Some((done, vec![])));
        assert_eq!(read_frame::<Reply>(&mut from).unwrap(), None);

        for end in 1..first {
            let error = read_frame::<Reply>(&mut &bytes[..end]).unwrap_err();
            assert_eq!(error.kind(), ErrorKind::UnexpectedEof, "cut at {end}");
        }
    }

    #[test]
    fn a_wait_is_told_with_what_it_is_for() {
        let fetching = |left| Reply::Fetching { seconds: 5, left }.told().unwrap();
        assert_eq!(
            fetching(12),
            "waiting for 5 s for the City's photo: 12 tiles left to fetch"
        );
        assert_eq!(
            fetching(1),
            "waiting for 5 s for the City's photo: 1 tile left to fetch"
        );
    }

    #[test]
    fn the_bytes_are_those_the_worker_reads() {
        let mut bytes = Vec::new();
        write_frame(&mut bytes, &serde_json::json!({ "id": 1 }), &[9]).unwrap();
        assert_eq!(bytes, b"\x08\0\0\0\x01\0\0\0{\"id\":1}\x09");
    }
}
