//! The version of a small made tree: what moves it and what does not, and which Node it names.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use assay::{Version, choose_node, version_of};
use tempfile::TempDir;

struct Tree {
    folder: TempDir,
}

impl Tree {
    fn new() -> Tree {
        let tree = Tree {
            folder: tempfile::tempdir().unwrap(),
        };
        tree.write(
            "pipeline/assayer/inputs.txt",
            "package.json\npipeline/assayer/worker.ts\nrust\n",
        );
        tree.write("package.json", "{}\n");
        tree.write("pipeline/assayer/worker.ts", "answer();\n");
        tree.write("pipeline/towers/1_b1.json", "{}\n");
        tree.write("rust/Cargo.toml", "[workspace]\n");
        tree.write("rust/assay/src/main.rs", "fn main() {}\n");
        tree.write("rust/target/release/assay", "a program\n");
        tree.write("rust/golden/request.json", "{}\n");
        tree.write("node/a/node", "a program\n");
        tree.write("node/b/node", "a program\n");
        tree
    }

    fn at(&self, path: &str) -> PathBuf {
        self.folder.path().join(path)
    }

    fn write(&self, path: &str, text: &str) {
        let file = self.at(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn version(&self) -> Version {
        self.version_with("node/a/node")
    }

    fn version_with(&self, node: &str) -> Version {
        version_of(self.folder.path(), &self.at(node)).unwrap()
    }
}

#[test]
fn sixteen_hex_digits_and_the_same_for_the_same_bytes() {
    let version = Tree::new().version_with("node/a/node");
    assert_eq!(version.0.len(), 16);
    assert!(version.0.bytes().all(|b| b"0123456789abcdef".contains(&b)));

    let tree = Tree::new();
    let before = tree.version();
    tree.write("package.json", "{}\n");
    assert_eq!(tree.version(), before);
}

#[test]
fn an_edit_gives_another_version_and_taking_it_back_the_first() {
    let tree = Tree::new();
    let before = tree.version();
    tree.write("pipeline/assayer/worker.ts", "answer(1);\n");
    assert_ne!(tree.version(), before);
    tree.write("pipeline/assayer/worker.ts", "answer();\n");
    assert_eq!(tree.version(), before);
}

#[test]
fn a_new_file_in_a_listed_folder_gives_another_version() {
    let tree = Tree::new();
    let before = tree.version();
    tree.write("rust/assay/src/new.rs", "");
    assert_ne!(tree.version(), before);
}

#[test]
fn a_renamed_file_gives_another_version() {
    let tree = Tree::new();
    let before = tree.version();
    let src = tree.at("rust/assay/src");
    fs::rename(src.join("main.rs"), src.join("other.rs")).unwrap();
    assert_ne!(tree.version(), before);
}

#[test]
fn another_list_gives_another_version() {
    let tree = Tree::new();
    let before = tree.version();
    // the folder's own file by its name too: the same files, and another list
    tree.write(
        "pipeline/assayer/inputs.txt",
        "package.json\npipeline/assayer/worker.ts\nrust\nrust/Cargo.toml\n",
    );
    assert_ne!(tree.version(), before);
}

#[test]
fn another_node_gives_another_version_and_a_link_to_the_same_one_does_not() {
    let tree = Tree::new();
    let before = tree.version();
    assert_ne!(tree.version_with("node/b/node"), before);
    std::os::unix::fs::symlink(tree.at("node/a/node"), tree.at("node/link")).unwrap();
    assert_eq!(tree.version_with("node/link"), before);
}

#[test]
fn a_shape_file_the_build_and_the_golden_answers_do_not_count() {
    let tree = Tree::new();
    let before = tree.version();
    tree.write("pipeline/towers/1_b1.json", "{\"format\":2}\n");
    tree.write("pipeline/towers/2_b2.json", "{}\n");
    tree.write("rust/target/release/assay", "another program\n");
    tree.write("rust/target/new", "");
    tree.write("rust/golden/request.json", "[]\n");
    assert_eq!(tree.version(), before);
}

#[test]
fn a_listed_file_that_is_missing_is_an_error_with_its_name() {
    let tree = Tree::new();
    fs::remove_file(tree.at("pipeline/assayer/worker.ts")).unwrap();
    let error = version_of(tree.folder.path(), &tree.at("node/a/node")).unwrap_err();
    assert!(
        error.to_string().contains("pipeline/assayer/worker.ts"),
        "{error}"
    );
}

/// A folder with programs called `node` under the given paths.
fn nodes(paths: &[&str]) -> TempDir {
    let folder = tempfile::tempdir().unwrap();
    for path in paths {
        let file = folder.path().join(path).join("node");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    }
    folder
}

fn choose(nvmrc: Option<&str>, nodes: &Path) -> Result<PathBuf, String> {
    let tree = tempfile::tempdir().unwrap();
    if let Some(text) = nvmrc {
        fs::write(tree.path().join(".nvmrc"), text).unwrap();
    }
    let path = std::env::join_paths([nodes.join("none"), nodes.join("path")]).unwrap();
    choose_node(tree.path(), Some(&nodes.join("nvm")), Some(&path))
        .map(|node| node.strip_prefix(nodes).unwrap().to_owned())
        .map_err(|error| error.to_string())
}

#[test]
fn node_is_the_highest_installed_one_that_nvmrc_allows() {
    let folder = nodes(&[
        "nvm/versions/node/v22.16.0/bin",
        "nvm/versions/node/v24.9.0/bin",
        "nvm/versions/node/v24.24.0/bin",
        "nvm/versions/node/v26.15.0/bin",
        "nvm/versions/node/v27.0.0-alpha.0.2.0/bin",
        "path",
    ]);
    let chosen = |nvmrc| choose(Some(nvmrc), folder.path());
    let nvm = |version: &str| Ok(format!("nvm/versions/node/{version}/bin/node").into());
    assert_eq!(chosen("24\n"), nvm("v24.24.0"));
    assert_eq!(chosen("v24.9\n"), nvm("v24.9.0"));
    assert_eq!(chosen("22.16.0"), nvm("v22.16.0"));
    // 2 is no 24
    assert_eq!(chosen("2"), Ok("path/node".into()));
}

#[test]
fn without_one_node_is_the_one_on_the_path() {
    let folder = nodes(&["nvm/versions/node/v26.15.0/bin", "path"]);
    let on_path = Ok(PathBuf::from("path/node"));
    assert_eq!(choose(Some("24"), folder.path()), on_path);
    assert_eq!(choose(Some("lts/*"), folder.path()), on_path);
    assert_eq!(choose(None, folder.path()), on_path);
}

#[test]
fn with_neither_it_is_an_error_that_says_so() {
    let folder = nodes(&["nvm/versions/node/v26.15.0/bin"]);
    let error = choose(Some("24"), folder.path()).unwrap_err();
    assert!(error.contains("needs Node 24"), "{error}");
    assert!(error.contains("nvm install"), "{error}");
}
