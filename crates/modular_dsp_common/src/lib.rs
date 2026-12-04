//! Pure DSP primitives, constants, and music-theory helpers shared across
//! Shoreline's DSP crates and runtime. Has zero dependency on the module
//! framework (`modular_runtime`, `modular_derive`) or N-API.

pub mod chord_names;
pub mod chord_naming;
pub mod chord_symbol;
pub mod consts;
pub mod enosc_tables;
pub mod scale;
pub mod scale_names;
pub mod seed_side;
pub mod utils;

pub use seed_side::SeedSide;

/// Maximum polyphonic signal lanes per port.
pub const PORT_MAX_LANES: usize = 64;
