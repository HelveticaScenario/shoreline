#[macro_use]
extern crate modular_derive;

use modular_runtime::module_state::ModuleStateBuilder;
use modular_runtime::params::ParamsDeserializer;
use modular_runtime::types::{Module, ModuleSchema, SampleableConstructor};
use std::collections::HashMap;

pub mod analog;
pub mod apf;
pub mod bandpass;
pub mod comb;
pub mod eq;
pub mod highpass;
pub mod jup6f;
pub mod lowpass;
pub mod lpg;
pub mod multimode;
pub mod notch;
pub mod resonant_svf;
mod svf_module;
pub mod vbf;

pub fn install_constructors(map: &mut HashMap<String, SampleableConstructor>) {
    lowpass::LowpassFilter::install_constructor(map);
    apf::Allpass::install_constructor(map);
    comb::Comb::install_constructor(map);
    highpass::HighpassFilter::install_constructor(map);
    bandpass::BandpassFilter::install_constructor(map);
    notch::NotchFilter::install_constructor(map);
    jup6f::Jup6f::install_constructor(map);
    lpg::Lpg::install_constructor(map);
    vbf::Vbf::install_constructor(map);
    multimode::Multimode::install_constructor(map);
    eq::ParametricEq::install_constructor(map);
    analog::install_constructors(map);
}

/// Register the per-module editor-state builders for this category.
pub fn install_module_state_builders(map: &mut HashMap<String, ModuleStateBuilder>) {
    map.insert(
        <eq::ParametricEq as Module>::MODULE_TYPE.to_string(),
        eq::eq_state_builder,
    );
}

pub fn install_params_deserializers(map: &mut HashMap<String, ParamsDeserializer>) {
    lowpass::LowpassFilter::install_params_deserializer(map);
    apf::Allpass::install_params_deserializer(map);
    comb::Comb::install_params_deserializer(map);
    highpass::HighpassFilter::install_params_deserializer(map);
    bandpass::BandpassFilter::install_params_deserializer(map);
    notch::NotchFilter::install_params_deserializer(map);
    jup6f::Jup6f::install_params_deserializer(map);
    lpg::Lpg::install_params_deserializer(map);
    vbf::Vbf::install_params_deserializer(map);
    multimode::Multimode::install_params_deserializer(map);
    eq::ParametricEq::install_params_deserializer(map);
    analog::install_params_deserializers(map);
}

pub fn schemas() -> Vec<ModuleSchema> {
    let mut schemas = vec![
        lowpass::LowpassFilter::get_schema(),
        apf::Allpass::get_schema(),
        comb::Comb::get_schema(),
        highpass::HighpassFilter::get_schema(),
        bandpass::BandpassFilter::get_schema(),
        notch::NotchFilter::get_schema(),
        jup6f::Jup6f::get_schema(),
        lpg::Lpg::get_schema(),
        vbf::Vbf::get_schema(),
        multimode::Multimode::get_schema(),
        eq::ParametricEq::get_schema(),
    ];
    schemas.extend(analog::schemas());
    schemas
}
