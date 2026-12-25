//! MIDI DSP modules for converting MIDI messages to control voltages.
//!
//! This module provides modules that read from the shared MIDI state
//! and output appropriate control voltages for use in the patch graph.

use std::collections::HashMap;

use modular_runtime::params::ParamsDeserializer;
use modular_runtime::types::{DeviceName, Module, ModuleSchema, SampleableConstructor};

mod control;
mod holds;
pub mod midi_cc;
pub mod midi_cv;

/// Whether a module that listens to `device` and `channel`, or to all of them
/// where unset, hears what `from` plays on channel `on`, counted from 0.
fn hears(device: Option<&str>, channel: Option<u8>, from: Option<&DeviceName>, on: u8) -> bool {
    device.is_none_or(|wanted| from.is_some_and(|got| got.as_str() == wanted))
        && channel.is_none_or(|wanted| on == wanted.saturating_sub(1))
}

pub fn install_constructors(map: &mut HashMap<String, SampleableConstructor>) {
    midi_cv::MidiCv::install_constructor(map);
    midi_cc::MidiCc::install_constructor(map);
}

pub fn install_params_deserializers(map: &mut HashMap<String, ParamsDeserializer>) {
    midi_cv::MidiCv::install_params_deserializer(map);
    midi_cc::MidiCc::install_params_deserializer(map);
}

pub fn schemas() -> Vec<ModuleSchema> {
    vec![midi_cv::MidiCv::get_schema(), midi_cc::MidiCc::get_schema()]
}
