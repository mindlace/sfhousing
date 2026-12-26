use std::collections::BTreeSet;
use std::fmt::{self, Write as _};
use std::fs;
use std::path::Path;

use sha2::{Digest, Sha256};

use crate::{Error, Result};

/// The list that pipeline/assayer/inputs.ts writes.
const INPUTS_FILE: &str = "pipeline/assayer/inputs.txt";
/// Not counted in a folder that is listed: inputs.ts and scripts/assay leave out the same.
const LEFT_OUT: [&str; 2] = ["rust/target", "rust/golden"];
const HEX_DIGITS: usize = 16;

/// Which tools give an answer, as 16 hex digits.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(pub String);

impl Version {
    /// None when the name is not one of a version.
    pub(crate) fn named(name: String) -> Option<Version> {
        let hex = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
        (name.len() == HEX_DIGITS && name.bytes().all(hex)).then_some(Version(name))
    }
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// The version of the worktree's tools as they are on the disk, committed or not: every file that
/// inputs.txt names and the list itself, the Node that runs the workers, and this program's target.
pub fn version_of(worktree: &Path, node: &Path) -> Result<Version> {
    let list = worktree.join(INPUTS_FILE);
    let listed = fs::read_to_string(&list).map_err(Error::at(&list))?;
    let mut files = BTreeSet::from([INPUTS_FILE.to_owned()]);
    for path in listed.lines().filter(|line| !line.is_empty()) {
        add_files(worktree, path, &mut files).map_err(|why| {
            Error(format!(
                "{path}, which {INPUTS_FILE} names, cannot be read: {why}"
            ))
        })?;
    }
    let mut hash = Sha256::new();
    for file in &files {
        hash.update(format!("{file}\0{}\n", hash_of(&worktree.join(file))?));
    }
    let node = node.canonicalize().map_err(Error::at(node))?;
    hash.update(format!("{}\n{}\n", node.display(), env!("ASSAY_TARGET")));
    Ok(Version(hex(&hash.finalize())[..HEX_DIGITS].to_owned()))
}

/// What scripts/assay calls the program built from this `rust/` folder: the sha256 of what
/// `sha256sum` prints for its files.
pub fn program_key(rust: &Path) -> Result<String> {
    let worktree = rust.parent().unwrap_or(rust);
    let mut files = BTreeSet::new();
    add_files(worktree, "rust", &mut files).map_err(Error::new)?;
    let mut hash = Sha256::new();
    for file in &files {
        let sum = hash_of(&worktree.join(file))?;
        hash.update(format!("{sum}  ./{}\n", &file["rust/".len()..]));
    }
    Ok(hex(&hash.finalize()))
}

/// Adds the file `path`, or every file under it. A link counts as what it leads to, and is passed
/// over in a folder when that is nothing, as an editor's lock file is; so is what is no file, such
/// as a socket. inputs.ts and scripts/assay do the same. The error names what could not be read.
fn add_files(
    worktree: &Path,
    path: &str,
    files: &mut BTreeSet<String>,
) -> std::result::Result<(), String> {
    if LEFT_OUT.contains(&path) {
        return Ok(());
    }
    let full = worktree.join(path);
    let failed = |why: std::io::Error| format!("{}: {why}", full.display());
    let found = fs::metadata(&full).map_err(failed)?;
    if found.is_file() {
        files.insert(path.to_owned());
    }
    if !found.is_dir() {
        return Ok(());
    }
    for entry in fs::read_dir(&full).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        if entry.file_type().map_err(failed)?.is_symlink() && !entry.path().exists() {
            continue;
        }
        let name = entry.file_name();
        let name = name
            .to_str()
            .ok_or_else(|| format!("{}: {name:?} is not UTF-8", full.display()))?;
        add_files(worktree, &format!("{path}/{name}"), files)?;
    }
    Ok(())
}

fn hash_of(file: &Path) -> Result<String> {
    let bytes = fs::read(file).map_err(Error::at(file))?;
    Ok(hex(&Sha256::digest(bytes)))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    })
}
