//! Analog-modelled filters: Sallen-Key, transistor ladder, diode ladder,
//! OTA cascade and the Wasp's inverter loop, each as a module per response
//! with an output per slope, and the leapfrog lowpass.
//!
//! Each topology is a [`kernel::Kernel`]: its circuit's structure
//! discretised with trapezoidal integrators, its delay-free feedback loop
//! solved every sample, and its saturation where the circuit has it.
//! [`runner::run`] drives a kernel per lane, at twice the engine rate when
//! `highRes` is set.

pub(crate) use modular_filters_fx_dsp::analog::cascade;
pub(crate) use modular_filters_fx_dsp::analog::diode;
mod diode_modules;
pub(crate) use modular_filters_fx_dsp::analog::kernel;
mod ladder_modules;
mod leapfrog;
mod module_macro;
mod ota_modules;
mod runner;
pub(crate) use modular_filters_fx_dsp::analog::sallen_key;
mod sallen_key_modules;
pub(crate) use modular_filters_fx_dsp::analog::wasp;
mod wasp_modules;

use std::collections::HashMap;

use modular_runtime::params::ParamsDeserializer;
use modular_runtime::types::{Module, ModuleSchema, SampleableConstructor};

/// Calls `$each!` with every analog filter module type.
macro_rules! for_each_module {
    ($each:ident) => {
        $each!(
            sallen_key_modules::LpfSk,
            sallen_key_modules::HpfSk,
            sallen_key_modules::BpfSk,
            sallen_key_modules::NotchSk,
            ladder_modules::LpfLadder,
            ladder_modules::HpfLadder,
            ladder_modules::BpfLadder,
            ladder_modules::NotchLadder,
            ladder_modules::ApfLadder,
            diode_modules::LpfDiode,
            diode_modules::HpfDiode,
            diode_modules::BpfDiode,
            diode_modules::NotchDiode,
            ota_modules::LpfOta,
            ota_modules::HpfOta,
            ota_modules::BpfOta,
            ota_modules::NotchOta,
            ota_modules::ApfOta,
            wasp_modules::LpfWasp,
            wasp_modules::HpfWasp,
            wasp_modules::BpfWasp,
            wasp_modules::NotchWasp,
            wasp_modules::ApfWasp,
            leapfrog::LpfLeapfrog
        )
    };
}

pub fn install_constructors(map: &mut HashMap<String, SampleableConstructor>) {
    macro_rules! install {
        ($($module:ty),*) => { $(<$module>::install_constructor(map);)* };
    }
    for_each_module!(install);
}

pub fn install_params_deserializers(map: &mut HashMap<String, ParamsDeserializer>) {
    macro_rules! install {
        ($($module:ty),*) => { $(<$module>::install_params_deserializer(map);)* };
    }
    for_each_module!(install);
}

pub fn schemas() -> Vec<ModuleSchema> {
    macro_rules! collect {
        ($($module:ty),*) => { vec![$(<$module>::get_schema()),*] };
    }
    for_each_module!(collect)
}
