use crate::input::{Input, Live, each_slot};
use deserr::Deserr;
use modular_drums_dsp::group::*;
use modular_drums_dsp::tr909::rs::*;
use modular_drums_dsp::voice::*;
use modular_runtime::poly::{PolyOutput, PolySignal};
use schemars::JsonSchema;
mod module;
pub(super) use module::*;
