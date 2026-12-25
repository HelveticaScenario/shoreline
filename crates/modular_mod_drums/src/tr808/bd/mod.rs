use deserr::Deserr;
use modular_drums_dsp::group::*;
use modular_drums_dsp::tr808::bd::*;
use modular_drums_dsp::voice::*;
use modular_runtime::poly::{PolyOutput, PolySignal};
use schemars::JsonSchema;
mod module;
pub(super) use module::*;
