//! Effects (FX) modules category.
//!
//! Contains waveshaping and distortion effects adapted from
//! the 4ms Ensemble Oscillator warp and twist modes.
//! Copyright 4ms Company. Used under GPL v3.

#[macro_use]
extern crate modular_derive;

use std::collections::HashMap;

use modular_runtime::params::ParamsDeserializer;
use modular_runtime::types::{Module, ModuleSchema, SampleableConstructor};

pub use modular_dsp_common::enosc_tables;

pub mod beads;
pub mod cheby;
pub mod convolve;
pub mod dattorro;
mod fft;
pub mod filterdc;
pub mod fold;
pub mod hall;
pub mod hilbert;
pub mod limiter;
pub mod overdrive;
pub mod plate;
pub mod quant_noise;
pub mod segment;
pub mod soft_clip;
pub mod spectral;

pub fn install_constructors(map: &mut HashMap<String, SampleableConstructor>) {
    fold::Fold::install_constructor(map);
    cheby::Cheby::install_constructor(map);
    convolve::Convolve::install_constructor(map);
    dattorro::Dattorro::install_constructor(map);
    overdrive::Overdrive::install_constructor(map);
    filterdc::FilterDc::install_constructor(map);
    plate::Plate::install_constructor(map);
    quant_noise::QuantNoise::install_constructor(map);
    hall::Hall::install_constructor(map);
    hilbert::Hilbert::install_constructor(map);
    limiter::Limiter::install_constructor(map);
    segment::Segment::install_constructor(map);
    soft_clip::SoftClip::install_constructor(map);
    spectral::SpectralWash::install_constructor(map);
    spectral::SpectralEcho::install_constructor(map);
    beads::BeadsReverb::install_constructor(map);
    beads::Granular::install_constructor(map);
    beads::GranularSampler::install_constructor(map);
    beads::WowFlutter::install_constructor(map);
    beads::ClockedDelay::install_constructor(map);
}

pub fn install_params_deserializers(map: &mut HashMap<String, ParamsDeserializer>) {
    fold::Fold::install_params_deserializer(map);
    cheby::Cheby::install_params_deserializer(map);
    convolve::Convolve::install_params_deserializer(map);
    dattorro::Dattorro::install_params_deserializer(map);
    overdrive::Overdrive::install_params_deserializer(map);
    filterdc::FilterDc::install_params_deserializer(map);
    plate::Plate::install_params_deserializer(map);
    quant_noise::QuantNoise::install_params_deserializer(map);
    hall::Hall::install_params_deserializer(map);
    hilbert::Hilbert::install_params_deserializer(map);
    limiter::Limiter::install_params_deserializer(map);
    segment::Segment::install_params_deserializer(map);
    soft_clip::SoftClip::install_params_deserializer(map);
    spectral::SpectralWash::install_params_deserializer(map);
    spectral::SpectralEcho::install_params_deserializer(map);
    beads::BeadsReverb::install_params_deserializer(map);
    beads::Granular::install_params_deserializer(map);
    beads::GranularSampler::install_params_deserializer(map);
    beads::WowFlutter::install_params_deserializer(map);
    beads::ClockedDelay::install_params_deserializer(map);
}

pub fn schemas() -> Vec<ModuleSchema> {
    vec![
        fold::Fold::get_schema(),
        cheby::Cheby::get_schema(),
        convolve::Convolve::get_schema(),
        dattorro::Dattorro::get_schema(),
        overdrive::Overdrive::get_schema(),
        filterdc::FilterDc::get_schema(),
        plate::Plate::get_schema(),
        quant_noise::QuantNoise::get_schema(),
        hall::Hall::get_schema(),
        hilbert::Hilbert::get_schema(),
        limiter::Limiter::get_schema(),
        segment::Segment::get_schema(),
        soft_clip::SoftClip::get_schema(),
        spectral::SpectralWash::get_schema(),
        spectral::SpectralEcho::get_schema(),
        beads::BeadsReverb::get_schema(),
        beads::Granular::get_schema(),
        beads::GranularSampler::get_schema(),
        beads::WowFlutter::get_schema(),
        beads::ClockedDelay::get_schema(),
    ]
}
