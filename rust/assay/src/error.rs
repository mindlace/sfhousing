use std::fmt::{self, Display};
use std::path::Path;

pub type Result<T> = std::result::Result<T, Error>;

/// Why the client or the server could not go on, in words for whoever called it.
#[derive(Debug)]
pub struct Error(pub(crate) String);

impl Error {
    pub fn new(why: impl Display) -> Error {
        Error(why.to_string())
    }

    /// For `map_err`: names the file, which an `io::Error` does not.
    pub(crate) fn at(path: &Path) -> impl FnOnce(std::io::Error) -> Error {
        move |why| Error(format!("{}: {why}", path.display()))
    }
}

impl Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}
