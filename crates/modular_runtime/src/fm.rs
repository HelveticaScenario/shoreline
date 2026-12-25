//! Frequency modulation mode shared by Shoreline oscillators and Mutable
//! Instruments voice wrappers.

use deserr::Deserr;
use modular_dsp_common::utils::voct_to_hz;
use schemars::JsonSchema;
use serde::Serialize;

use crate::types::{CableSource, Connect, LaneExpansion, PreviousIds};

/// FM synthesis mode for oscillators.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserr, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase)]
pub enum FmMode {
    /// through-zero: deep modulation can push the frequency below zero, running the wave backwards
    #[default]
    ThroughZero,
    /// linear: like throughZero, but the frequency stops at zero
    Lin,
    /// exponential: `fm` adds to the pitch, one octave per volt
    Exp,
}

impl Connect for FmMode {
    fn apply_default_connections(&mut self) {}
    fn connect(&mut self, _patch: &crate::patch::Patch) {}
    fn collect_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn collect_lane_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn expand_lanes(&mut self, _expansion: &LaneExpansion) {}
    fn inject_index_ptr(&mut self, _ptr: *const std::cell::Cell<usize>) {}
    fn mark_glides(&mut self, _old: Option<&Self>, _generation: u64, _ids: &dyn PreviousIds) {}
}

/// Calculate frequency with FM modulation applied.
///
/// Given a base pitch in V/Oct, an FM modulation value, and an FM mode,
/// returns the modulated frequency in Hz.
#[inline]
pub fn apply_fm(pitch: f32, fm: f32, fm_mode: FmMode) -> f32 {
    match fm_mode {
        FmMode::Exp => voct_to_hz(pitch + fm),
        FmMode::Lin => (voct_to_hz(pitch) * (1.0 + fm)).max(0.0),
        FmMode::ThroughZero => voct_to_hz(pitch) * (1.0 + fm),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_mode_maps_pitch_and_fm_to_hz() {
        // C4 is 261.6256 Hz.
        let cases = [
            (FmMode::Exp, 1.0, 523.2511),
            (FmMode::Exp, -2.0, 65.4064),
            (FmMode::Lin, 1.0, 523.2511),
            (FmMode::Lin, -2.0, 0.0),
            (FmMode::ThroughZero, 1.0, 523.2511),
            (FmMode::ThroughZero, -2.0, -261.6256),
        ];
        for (mode, fm, expected) in cases {
            let hz = apply_fm(0.0, fm, mode);
            assert!(
                (hz - expected).abs() < 0.01,
                "{mode:?} with fm {fm}: {hz} Hz, expected {expected} Hz"
            );
        }
    }
}
