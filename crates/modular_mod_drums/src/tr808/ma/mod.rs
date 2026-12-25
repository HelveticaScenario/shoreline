use deserr::Deserr;
use modular_drums_dsp::tr808::circuit::*;
use modular_drums_dsp::tr808::ma::*;
use modular_drums_dsp::voice::*;
use modular_dsp_common::utils::rng::seed_base;
use modular_runtime::poly::{PolyOutput, PolySignal};
use schemars::JsonSchema;
mod module;
pub(super) use module::*;
