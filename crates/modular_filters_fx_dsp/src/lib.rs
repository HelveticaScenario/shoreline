//! Pure DSP engines for filters (SVF, analog topologies, allpass, multimode)
//! and Mutable Instruments Beads effects, independent of Shoreline's module
//! framework.

pub mod analog;
pub mod apf;
pub mod beads;
pub mod multimode;
pub mod response;
pub mod svf_core;
