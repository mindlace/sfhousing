//! What is wrong with a question that has no answer.

use std::fmt;

use crate::{Cloud, MESH_REACH_M};

/// Why a question to the points is refused: a number that is none, one that asks for
/// nothing, or a building the survey has no points of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BadQuestion(String);

impl fmt::Display for BadQuestion {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for BadQuestion {}

pub(crate) fn refuse(why: impl fmt::Display) -> Result<(), BadQuestion> {
    Err(BadQuestion(why.to_string()))
}

/// The numbers are numbers, and none is further off than a shape may reach.
pub(crate) fn are_near(name: &str, numbers: &[f64]) -> Result<(), BadQuestion> {
    let is_far = |n: &&f64| n.is_nan() || n.abs() > MESH_REACH_M;
    match numbers.iter().find(is_far) {
        Some(n) => refuse(format_args!(
            "{name} is {n}: it has to be a number, at most {MESH_REACH_M} either way"
        )),
        None => Ok(()),
    }
}

/// The survey has a point of the building: without, every number would be made up.
pub(crate) fn has_points(cloud: &Cloud) -> Result<(), BadQuestion> {
    if cloud.has_points() {
        return Ok(());
    }
    refuse("the survey has no points here")
}

pub(crate) fn is_over_none(name: &str, number: f64) -> Result<(), BadQuestion> {
    are_near(name, &[number])?;
    if number > 0.0 {
        return Ok(());
    }
    refuse(format_args!("{name} is {number}: it has to be over 0"))
}
