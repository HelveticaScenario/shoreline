//! Core Shoreline DSP modules: oscillators, sequencers, audio I/O & mixers,
//! samplers, MIDI, phase/chaos/dynamics.

#[macro_use]
extern crate modular_derive;

use std::collections::HashMap;

use modular_runtime::module_state::ModuleStateBuilder;
use modular_runtime::params::ParamsDeserializer;
use modular_runtime::types::{ModuleSchema, SampleableConstructor};

pub use modular_dsp_common::{consts, utils};

pub mod chaos;
pub mod core;
pub mod dynamics;
pub mod midi;
pub mod oscillators;
pub mod phase;
pub mod phase_warp;
pub mod samplers;
pub mod seq;

pub fn install_constructors(map: &mut HashMap<String, SampleableConstructor>) {
    chaos::install_constructors(map);
    core::install_constructors(map);
    dynamics::install_constructors(map);
    oscillators::install_constructors(map);
    phase::install_constructors(map);
    seq::install_constructors(map);
    midi::install_constructors(map);
    samplers::install_constructors(map);
}

pub fn install_params_deserializers(map: &mut HashMap<String, ParamsDeserializer>) {
    chaos::install_params_deserializers(map);
    core::install_params_deserializers(map);
    dynamics::install_params_deserializers(map);
    oscillators::install_params_deserializers(map);
    phase::install_params_deserializers(map);
    seq::install_params_deserializers(map);
    midi::install_params_deserializers(map);
    samplers::install_params_deserializers(map);
}

pub fn install_module_state_builders(map: &mut HashMap<String, ModuleStateBuilder>) {
    seq::install_module_state_builders(map);
}

pub fn schemas() -> Vec<ModuleSchema> {
    [
        chaos::schemas(),
        core::schemas(),
        dynamics::schemas(),
        oscillators::schemas(),
        phase::schemas(),
        seq::schemas(),
        midi::schemas(),
        samplers::schemas(),
    ]
    .concat()
}

#[cfg(test)]
pub(crate) fn get_constructors() -> HashMap<String, SampleableConstructor> {
    let mut map = HashMap::new();
    install_constructors(&mut map);
    map
}

#[cfg(test)]
pub(crate) fn get_params_deserializers() -> HashMap<String, ParamsDeserializer> {
    let mut map = HashMap::new();
    install_params_deserializers(&mut map);
    map
}
