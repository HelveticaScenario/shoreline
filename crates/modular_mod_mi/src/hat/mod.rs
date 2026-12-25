//! `$mi.hiHat`: Plaits' hi-hat engine, its 808-style hat and its
//! ring-modulated variant side by side.

pub(crate) use modular_mi_dsp::hat::hat_drum;
mod hi_hat;
mod lane;

pub use hi_hat::MiHiHat;

#[cfg(test)]
mod tests;
