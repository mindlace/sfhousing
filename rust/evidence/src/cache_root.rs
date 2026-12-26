use std::env;
use std::ffi::OsString;
use std::path::{Path, PathBuf, absolute};

/// The machine's shared cache, found as pipeline/lib/cache-root.ts finds it: `SFH_CACHE_DIR`, else
/// `$XDG_CACHE_HOME/sfhousing` (absolute only), else `~/.cache/sfhousing`. None without any of them.
pub fn cache_root() -> Option<PathBuf> {
    root_of(
        env::var_os("SFH_CACHE_DIR"),
        env::var_os("XDG_CACHE_HOME"),
        env::home_dir(),
    )
}

/// A variable that is set and empty is as one not set.
fn root_of(own: Option<OsString>, xdg: Option<OsString>, home: Option<PathBuf>) -> Option<PathBuf> {
    if let Some(own) = own.filter(|own| !own.is_empty()) {
        return absolute(own).ok();
    }
    match xdg.filter(|xdg| Path::new(xdg).is_absolute()) {
        Some(xdg) => Some(Path::new(&xdg).join("sfhousing")),
        None => home.map(|home| home.join(".cache/sfhousing")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root(own: Option<&str>, xdg: Option<&str>) -> Option<PathBuf> {
        root_of(
            own.map(OsString::from),
            xdg.map(OsString::from),
            Some(PathBuf::from("/home/me")),
        )
    }

    #[test]
    fn the_root_is_found_as_the_pipeline_finds_it() {
        let usual = Some(PathBuf::from("/home/me/.cache/sfhousing"));
        assert_eq!(root(None, None), usual);
        assert_eq!(root(Some(""), Some("")), usual);
        assert_eq!(root(None, Some("not/absolute")), usual);
        let xdg = Some(PathBuf::from("/xdg/sfhousing"));
        assert_eq!(root(None, Some("/xdg")), xdg);
        assert_eq!(root(Some("/own"), Some("/xdg")), Some("/own".into()));
        let here = std::env::current_dir().unwrap().join("own");
        assert_eq!(root(Some("own"), None), Some(here));
    }
}
