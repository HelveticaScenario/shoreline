//! Pure Mutable Instruments DSP ports (Plaits engines, oscillators, filters,
//! resonators, drums, speech, and six-op FM). Zero dependency on Shoreline's
//! module framework, proc-macros, or N-API.

pub mod additive {
    pub mod spectrum;
}
pub mod chiptune {
    pub mod arpeggiator;
    pub mod nes_triangle;
    pub mod super_square;
}
pub mod chords {
    pub mod wavetable;
}
pub mod core;
pub mod divide_down {
    pub mod oscillator;
}
pub mod formant {
    pub mod grainlet;
}
pub mod hat {
    pub mod hat_drum;
    mod noise;
}
pub mod kick {
    pub mod analog_drum;
    pub mod synthetic_drum;
}
pub mod modal {
    pub mod resonator;
}
pub mod noise {
    pub mod clocked;
}
pub mod particles {
    pub mod diffuser;
    pub mod particle;
}
pub mod phase_distortion {
    pub mod oscillator;
}
pub mod six_op {
    mod algorithms;
    mod envelope;
    mod lfo;
    pub mod patch;
    #[cfg(test)]
    #[path = "../../tests/plaits_voices/mod.rs"]
    mod plaits_voices;
    pub mod pool;
    pub mod syx;
    mod units;
    pub mod voice;
}
pub mod snare {
    pub mod analog_drum;
    pub mod synthetic_drum;
}
pub mod speak {
    pub mod speaker;
}
pub mod string {
    pub mod model;
}
pub mod swarm {
    pub mod voice;
}
pub mod wave_terrain {
    pub mod terrain;
}
pub mod z_osc {
    pub mod z;
}
