use std::fs;
use std::os::unix::net::SocketAddr;
use std::path::{Path, PathBuf};

use crate::{Error, Result, Version};

/// `assayer/` in the machine's shared cache. Besides the folders named here it holds `programs/`,
/// which is scripts/assay's.
#[derive(Clone, Debug)]
pub struct Home {
    pub root: PathBuf,
}

impl Home {
    /// In the cache of pipeline/lib/cache-root.ts.
    pub fn find() -> Result<Home> {
        let cache = sfh_evidence::cache_root()
            .ok_or_else(|| Error::new("no home folder: set SFH_CACHE_DIR"))?;
        Ok(Home {
            root: cache.join("assayer"),
        })
    }

    /// The shared cache itself.
    pub fn cache(&self) -> &Path {
        self.root.parent().unwrap_or(&self.root)
    }

    pub fn version_dir(&self, v: &Version) -> PathBuf {
        self.root.join(&v.0)
    }

    pub fn slots(&self) -> PathBuf {
        self.root.join("slots")
    }

    pub fn city(&self) -> PathBuf {
        self.root.join("city")
    }

    /// Held by whoever makes, starts or clears the version. It is outside the version's folder,
    /// which comes and goes, and stays: whoever waits for a lock file that was removed would get a
    /// lock that nobody else sees.
    pub(crate) fn start_lock(&self, v: &Version) -> PathBuf {
        self.root.join("locks").join(&v.0)
    }

    pub(crate) fn socket(&self, v: &Version) -> PathBuf {
        self.version_dir(v).join("socket")
    }

    pub(crate) fn server_lock(&self, v: &Version) -> PathBuf {
        self.version_dir(v).join("server.lock")
    }

    pub(crate) fn server_log(&self, v: &Version) -> PathBuf {
        self.version_dir(v).join("server.log")
    }

    pub(crate) fn ready(&self, v: &Version) -> PathBuf {
        self.version_dir(v).join("ready")
    }

    /// A socket's path is short on every system (104 bytes on macOS), so says what to do.
    pub(crate) fn check_socket_path(&self, v: &Version) -> Result<()> {
        let socket = self.socket(v);
        match SocketAddr::from_pathname(&socket) {
            Ok(_) => Ok(()),
            Err(why) => Err(Error(format!(
                "{} cannot be a socket ({why}): set SFH_CACHE_DIR to a folder with a shorter path",
                socket.display()
            ))),
        }
    }

    /// The versions that have a folder, sorted; whatever else is in `assayer/` is passed over.
    pub(crate) fn versions(&self) -> Vec<Version> {
        let mut versions: Vec<Version> = names_in(&self.root).filter_map(Version::named).collect();
        versions.sort();
        versions
    }

    /// Where a version's folder is made before it has its name.
    pub(crate) fn partial(&self, v: &Version) -> PathBuf {
        self.root.join(format!("{v}{PARTIAL}"))
    }

    /// The versions that have one, and those folders.
    pub(crate) fn partials(&self) -> Vec<(Version, PathBuf)> {
        names_in(&self.root)
            .filter_map(|name| Version::named(name.strip_suffix(PARTIAL)?.to_owned()))
            .map(|version| (version.clone(), self.partial(&version)))
            .collect()
    }

    /// The keys of the programs that scripts/assay built, and their folders.
    pub(crate) fn programs(&self) -> Vec<(String, PathBuf)> {
        let programs = self.root.join("programs");
        names_in(&programs)
            .map(|key| (key.clone(), programs.join(key)))
            .collect()
    }
}

const PARTIAL: &str = ".partial";

fn names_in(folder: &Path) -> impl Iterator<Item = String> {
    fs::read_dir(folder)
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
}
