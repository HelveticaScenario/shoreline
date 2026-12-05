//! Pure circuit-level DSP models for the TR-808 and TR-909 drum voices.
//! Zero dependency on Shoreline's module framework, proc-macros, or N-API.

mod analog;
mod clap;
pub mod group;
pub mod input;
mod mna;
mod pitch_level;
pub mod simd;
pub mod tr808;
pub mod tr909;
pub mod voice;
