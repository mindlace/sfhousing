use std::env;
use std::ffi::OsStr;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use crate::{Error, Result};

/// The Node that runs the workers for this worktree. Shells differ in their `node`, and it is part
/// of the version, so it is chosen here, the same in every shell.
pub fn find_node(worktree: &Path) -> Result<PathBuf> {
    let nvm = env::var_os("NVM_DIR")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|home| home.join(".nvm")));
    choose_node(worktree, nvm.as_deref(), env::var_os("PATH").as_deref())
}

/// The highest version that nvm has and the worktree's .nvmrc allows, else the first on the path.
pub fn choose_node(worktree: &Path, nvm: Option<&Path>, path: Option<&OsStr>) -> Result<PathBuf> {
    let nvmrc = fs::read_to_string(worktree.join(".nvmrc")).unwrap_or_default();
    let installed = numbers(nvmrc.trim())
        .zip(nvm)
        .and_then(|(allowed, nvm)| highest(&nvm.join("versions/node"), &allowed));
    if let Some(node) = installed {
        return Ok(node);
    }
    env::split_paths(path.unwrap_or_default())
        .map(|dir| dir.join("node"))
        .find(|node| can_run(node))
        .ok_or_else(|| {
            let wanted = format!("Node {}", nvmrc.trim());
            Error(format!(
                "assay needs {}: nvm has none that .nvmrc allows and there is no node on the \
                 PATH. Run nvm install in {}",
                wanted.trim(),
                worktree.display()
            ))
        })
}

fn highest(versions: &Path, allowed: &[u32]) -> Option<PathBuf> {
    fs::read_dir(versions)
        .ok()?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let version = numbers(entry.file_name().to_str()?)?;
            let node = entry.path().join("bin/node");
            (version.starts_with(allowed) && can_run(&node)).then_some((version, node))
        })
        .max()
        .map(|(_, node)| node)
}

/// `v24.24.0` or a part of it, `24`; None for what is not a plain version, such as `lts/*`.
fn numbers(version: &str) -> Option<Vec<u32>> {
    let version = version.strip_prefix('v').unwrap_or(version);
    version.split('.').map(|part| part.parse().ok()).collect()
}

fn can_run(file: &Path) -> bool {
    fs::metadata(file).is_ok_and(|found| found.is_file() && found.permissions().mode() & 0o111 != 0)
}
