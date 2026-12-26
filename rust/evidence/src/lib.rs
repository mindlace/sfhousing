//! The evidence a model is measured against, each kind read into a building's own frame.

mod cache;
mod cache_root;
mod ept;
mod error;
mod fetch;
mod lidar;
mod projection;
#[cfg(test)]
mod testing;

pub use cache::{Evidence, EvidenceCache, PointsKey};
pub use cache_root::cache_root;
pub use ept::Ept;
pub use error::{Error, Result};
pub use fetch::{Fetch, FetchError, Web};
pub use lidar::{EvidenceKind, SURVEY_URL, survey_count, survey_points};
pub use projection::{from_7131, to_7131};
