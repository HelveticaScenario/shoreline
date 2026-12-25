use std::collections::HashMap;

use modular_runtime::params::ParamsDeserializer;
use modular_runtime::types::{Module, ModuleSchema, SampleableConstructor};

pub use modular_runtime::audio_in;
pub mod clock;
pub mod mix;
pub mod pan;
pub mod rotate;
pub mod set_lanes;
pub mod signal;
pub mod stereo;
pub mod stereo_fold;

pub fn install_constructors(map: &mut HashMap<String, SampleableConstructor>) {
    signal::Signal::install_constructor(map);
    mix::Mix::install_constructor(map);
    set_lanes::SetLanes::install_constructor(map);
    stereo::Stereo::install_constructor(map);
    stereo::Mono::install_constructor(map);
    stereo::Left::install_constructor(map);
    stereo::Right::install_constructor(map);
    stereo::Mid::install_constructor(map);
    stereo::SideOf::install_constructor(map);
    stereo::FromMidSide::install_constructor(map);
    pan::Pan::install_constructor(map);
    rotate::Rotate::install_constructor(map);
    stereo_fold::StereoFold::install_constructor(map);
    clock::Clock::install_constructor(map);
}

pub fn install_params_deserializers(map: &mut HashMap<String, ParamsDeserializer>) {
    signal::Signal::install_params_deserializer(map);
    mix::Mix::install_params_deserializer(map);
    set_lanes::SetLanes::install_params_deserializer(map);
    stereo::Stereo::install_params_deserializer(map);
    stereo::Mono::install_params_deserializer(map);
    stereo::Left::install_params_deserializer(map);
    stereo::Right::install_params_deserializer(map);
    stereo::Mid::install_params_deserializer(map);
    stereo::SideOf::install_params_deserializer(map);
    stereo::FromMidSide::install_params_deserializer(map);
    pan::Pan::install_params_deserializer(map);
    rotate::Rotate::install_params_deserializer(map);
    stereo_fold::StereoFold::install_params_deserializer(map);
    clock::Clock::install_params_deserializer(map);
}

pub fn schemas() -> Vec<ModuleSchema> {
    vec![
        signal::Signal::get_schema(),
        mix::Mix::get_schema(),
        set_lanes::SetLanes::get_schema(),
        stereo::Stereo::get_schema(),
        stereo::Mono::get_schema(),
        stereo::Left::get_schema(),
        stereo::Right::get_schema(),
        stereo::Mid::get_schema(),
        stereo::SideOf::get_schema(),
        stereo::FromMidSide::get_schema(),
        pan::Pan::get_schema(),
        rotate::Rotate::get_schema(),
        stereo_fold::StereoFold::get_schema(),
        clock::Clock::get_schema(),
    ]
}
