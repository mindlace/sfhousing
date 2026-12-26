//! A survey's files served from memory, for the tests.

use std::collections::HashMap;
use std::sync::Mutex;

use crate::{Fetch, FetchError};

/// Files by address, and every address asked for.
pub struct Served {
    files: HashMap<String, Vec<u8>>,
    asked: Mutex<Vec<String>>,
}

impl Served {
    pub fn of<const N: usize>(files: [(&str, &str); N]) -> Served {
        Served::from_files(files.map(|(url, text)| (url.to_owned(), text.as_bytes().to_vec())))
    }

    pub fn from_files(files: impl IntoIterator<Item = (String, Vec<u8>)>) -> Served {
        Served {
            files: files.into_iter().collect(),
            asked: Mutex::default(),
        }
    }

    pub fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }
}

impl Fetch for Served {
    fn get(&self, url: &str) -> Result<Vec<u8>, FetchError> {
        self.asked.lock().unwrap().push(url.to_owned());
        self.files.get(url).cloned().ok_or(FetchError::Status(404))
    }
}
