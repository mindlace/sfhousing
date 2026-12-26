//! Tells the program which target it is built for: cargo gives that to a build script alone.

fn main() {
    let target = std::env::var("TARGET").expect("cargo sets TARGET");
    println!("cargo:rustc-env=ASSAY_TARGET={target}");
    println!("cargo:rerun-if-changed=build.rs");
}
