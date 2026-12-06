//! Port of Mutable Instruments Beads (beads/dsp, copyright 2017 Emilie
//! Gillet, MIT licence), split into modules: grain voices (`$granular`,
//! `$granularSampler`), the delay mode (`$clockedDelay`), wow and flutter
//! (`$wowFlutter`) and the reverb with its limiters (`$reverb`). Grains start
//! on an external trigger.

pub(crate) use modular_filters_fx_dsp::beads::buffer;
pub(crate) use modular_filters_fx_dsp::beads::chain;
mod clocked_delay;
pub(crate) use modular_filters_fx_dsp::beads::delay_chain;
pub(crate) use modular_filters_fx_dsp::beads::delay_controller;
mod flutter;
mod fresh;
pub(crate) use modular_filters_fx_dsp::beads::grain;
mod grains;
pub(crate) use modular_filters_fx_dsp::beads::grains_chain;
pub(crate) use modular_filters_fx_dsp::beads::granular;
pub(crate) use modular_filters_fx_dsp::beads::player;
pub(crate) use modular_filters_fx_dsp::beads::primitives;
pub(crate) use modular_filters_fx_dsp::beads::queue;
pub(crate) use modular_filters_fx_dsp::beads::resample;
pub(crate) use modular_filters_fx_dsp::beads::reverb;
mod sampler;
mod verb;
pub(crate) use modular_filters_fx_dsp::beads::voice;
mod wav_load;
pub(crate) use modular_filters_fx_dsp::beads::wow_flutter;

#[cfg(test)]
mod tests;

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::sanitize;
use modular_runtime::poly::{PolySignal, PolySignalExt};

use chain::Media;
pub use clocked_delay::ClockedDelay;
pub use flutter::WowFlutter;
pub use grains::Granular;
use player::GrainParams;
pub use sampler::GranularSampler;
pub use verb::BeadsReverb;

/// Volts per hardware full scale.
const FULL_SCALE_VOLTS: f32 = 5.0;

/// Sound character, after Beads' four quality settings. Lower qualities
/// sound darker and grittier and hold more audio.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserr, JsonSchema, Connect)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase)]
pub enum GranularQuality {
    /// clean and clear
    #[default]
    Digital,
    /// slightly gritty, like early digital samplers
    Vintage,
    /// darker and softer, like clean tape
    CleanTape,
    /// lo-fi and noisy, like worn tape
    DirtyTape,
}

impl GranularQuality {
    fn media(self) -> Media {
        match self {
            GranularQuality::Digital => Media::Digital,
            GranularQuality::Vintage => Media::VintageDigital,
            GranularQuality::CleanTape => Media::CleanTape,
            GranularQuality::DirtyTape => Media::DirtyTape,
        }
    }
}

/// Map a 0–5 V control to the hardware's 0–1 range.
#[inline]
fn unit(v: f32) -> f32 {
    (v / FULL_SCALE_VOLTS).clamp(0.0, 1.0)
}

/// Unspread grain controls of `voice`, read from the grain inputs in volts.
fn grain_params(
    time: &Option<PolySignal>,
    size: &Option<PolySignal>,
    shape: &Option<PolySignal>,
    freq: &Option<PolySignal>,
    root_freq: &Option<PolySignal>,
    voice: usize,
) -> GrainParams {
    let freq = freq.value_or(voice, 0.0);
    let root = root_freq.value_or(voice, 0.0);
    GrainParams {
        time: unit(time.value_or(voice, 0.0)),
        size: (sanitize(size.value_or(voice, 2.75)) / FULL_SCALE_VOLTS).clamp(-1.0, 1.0),
        shape: unit(shape.value_or(voice, 3.33)),
        pitch: sanitize((freq - root) * 12.0).clamp(-84.0, 84.0),
        spread: 0.0,
    }
}

/// Whether every signal input reads the same on both sides of each lane, so
/// a grain module can play each lane from one voice. Main thread only.
fn sides_match(params: &impl modular_runtime::types::PolySignalFields) -> bool {
    params.poly_signal_fields().iter().all(|p| p.sides_match())
}

/// `signal` at side `side` read for its whole lane: the average of the
/// lane's two sides, 0 when disconnected. The two sides' grains start
/// together with one pan, so their spread is one setting.
#[inline]
fn folded(signal: &Option<PolySignal>, side: usize) -> f32 {
    let left = side - side % 2;
    0.5 * (signal.value_or(left, 0.0) + signal.value_or(left + 1, 0.0))
}

/// Lane `lane` of an audio input in hardware units.
#[inline]
fn input_value(input: &PolySignal, lane: usize) -> f32 {
    sanitize(input.get_value(lane)) * (1.0 / FULL_SCALE_VOLTS)
}
