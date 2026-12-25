use deserr::Deserr;
use modular_drums_dsp::tr808::circuit::*;
use modular_drums_dsp::tr808::rs::*;
use modular_drums_dsp::voice::*;
use modular_runtime::poly::{PolyOutput, PolySignal};
use schemars::JsonSchema;
mod module;
pub(super) use module::*;
