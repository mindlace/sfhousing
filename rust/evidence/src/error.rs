use std::fmt;
use std::path::{Path, PathBuf};

use crate::FetchError;

pub type Result<T> = std::result::Result<T, Error>;

/// Why evidence could not be read.
#[derive(Debug, Clone)]
pub enum Error {
    /// A download failed.
    Fetch { url: String, why: FetchError },
    /// A file could not be read, written or understood.
    File { path: PathBuf, why: String },
}

impl Error {
    pub(crate) fn file(path: &Path, why: impl fmt::Display) -> Error {
        Error::File {
            path: path.to_owned(),
            why: why.to_string(),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Fetch { url, why } => write!(f, "{url}: {why}"),
            Error::File { path, why } => write!(f, "{}: {why}", path.display()),
        }
    }
}

impl std::error::Error for Error {}
