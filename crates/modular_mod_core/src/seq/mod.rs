//! Sequencer modules for the modular synthesizer.
//!
//! This module provides:
//! - `Seq`: A Strudel/TidalCycles style sequencer using the pattern system.
//!   Patterns lower to it through [`lower`]; scale patterns (`.scale(...)`)
//!   read their atoms as the [`interval_value`] degree type.

use std::collections::HashMap;

use modular_runtime::module_state::ModuleStateBuilder;
use modular_runtime::params::ParamsDeserializer;
use modular_runtime::types::{Module, ModuleSchema, SampleableConstructor};

pub mod arp;
pub(crate) mod cache;
pub mod drum_map;
mod glide;
pub mod glide_curve;
pub mod groove;
pub mod highlight;
pub use modular_pattern::interval_value;
pub mod keyframes;
mod lower;
pub mod pianoroll;
#[expect(
    clippy::module_inception,
    reason = "`$seq` shares the name of its directory"
)]
pub mod seq;
pub mod seq_value;
pub mod step;

pub use highlight::{SeqHighlightMeta, SeqHighlightState, seq_state_builder};
pub use interval_value::IntervalValue;
pub use seq_value::{SeqPatternParam, SeqValue};

/// A sequencer created at most this long after a step boundary plays that
/// step. Quantized patch swaps land within a sample or two of the bar or beat
/// line.
pub(crate) const FRESH_WINDOW_SECS: f64 = 0.002;

pub fn install_constructors(map: &mut HashMap<String, SampleableConstructor>) {
    seq::Seq::install_constructor(map);
    keyframes::Keyframes::install_constructor(map);
    step::Step::install_constructor(map);
    arp::Arp::install_constructor(map);
    arp::picker::ArpPicker::install_constructor(map);
    drum_map::DrumMap::install_constructor(map);
    groove::Groove::install_constructor(map);
}

pub fn install_params_deserializers(map: &mut HashMap<String, ParamsDeserializer>) {
    seq::Seq::install_params_deserializer(map);
    keyframes::Keyframes::install_params_deserializer(map);
    step::Step::install_params_deserializer(map);
    arp::Arp::install_params_deserializer(map);
    arp::picker::ArpPicker::install_params_deserializer(map);
    drum_map::DrumMap::install_params_deserializer(map);
    groove::Groove::install_params_deserializer(map);
}

/// Register the per-module editor-state builders for this category.
pub fn install_module_state_builders(map: &mut HashMap<String, ModuleStateBuilder>) {
    map.insert(
        <seq::Seq as Module>::MODULE_TYPE.to_string(),
        highlight::seq_state_builder,
    );
    map.insert(
        <keyframes::Keyframes as Module>::MODULE_TYPE.to_string(),
        keyframes::keyframes_state_builder,
    );
}

pub fn schemas() -> Vec<ModuleSchema> {
    vec![
        seq::Seq::get_schema(),
        keyframes::Keyframes::get_schema(),
        step::Step::get_schema(),
        arp::Arp::get_schema(),
        arp::picker::ArpPicker::get_schema(),
        drum_map::DrumMap::get_schema(),
        groove::Groove::get_schema(),
    ]
}
