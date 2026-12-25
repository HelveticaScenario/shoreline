use std::collections::HashMap;
use std::sync::LazyLock;

use modular_runtime::module_state::ModuleStateBuilder;
use modular_runtime::params::ParamsDeserializer;
pub use modular_runtime::patch::StereoLayout;
use modular_runtime::types::{ModuleSchema, OutputPrecision, OutputType, SampleableConstructor};

pub use modular_dsp_common::{chord_naming, consts, utils};
pub use modular_mod_core::{
    chaos, core, dynamics, midi, oscillators, phase, phase_warp, samplers, seq,
};
pub use modular_mod_drums as drums;
pub use modular_mod_filters as filters;
pub use modular_mod_fx as fx;
pub use modular_mod_mi as mi;
pub use modular_mod_utilities as utilities;

pub fn get_constructors() -> HashMap<String, SampleableConstructor> {
    let mut map = HashMap::new();
    modular_mod_core::install_constructors(&mut map);
    modular_mod_drums::install_constructors(&mut map);
    modular_mod_fx::install_constructors(&mut map);
    modular_mod_filters::install_constructors(&mut map);
    modular_mod_utilities::install_constructors(&mut map);
    modular_mod_mi::install_constructors(&mut map);
    map
}

/// Returns a map of `module_type` -> editor-state builder function.
///
/// A builder turns a module's raw params JSON into its pre-allocated live slot
/// plus immutable metadata (see [`crate::module_state`]). Only modules that
/// publish per-module editor state register one: `$cycle`, `$eq` and `$keyframes`.
pub fn get_module_state_builders() -> HashMap<String, ModuleStateBuilder> {
    let mut map = HashMap::new();
    modular_mod_core::install_module_state_builders(&mut map);
    modular_mod_filters::install_module_state_builders(&mut map);
    modular_mod_utilities::install_module_state_builders(&mut map);
    map
}

/// Returns a map of `module_type` -> params deserializer function.
///
/// A params deserializer takes a JSON value (with `__argument_spans` already stripped)
/// and returns a `CachedParams` containing the typed params and derived lane count.
pub fn get_params_deserializers() -> HashMap<String, ParamsDeserializer> {
    let mut map = HashMap::new();
    modular_mod_core::install_params_deserializers(&mut map);
    modular_mod_drums::install_params_deserializers(&mut map);
    modular_mod_fx::install_params_deserializers(&mut map);
    modular_mod_filters::install_params_deserializers(&mut map);
    modular_mod_utilities::install_params_deserializers(&mut map);
    modular_mod_mi::install_params_deserializers(&mut map);
    map
}

pub fn schema() -> Vec<ModuleSchema> {
    [
        chaos::schemas(),
        core::schemas(),
        drums::schemas(),
        dynamics::schemas(),
        fx::schemas(),
        oscillators::schemas(),
        filters::schemas(),
        phase::schemas(),
        utilities::schemas(),
        seq::schemas(),
        midi::schemas(),
        mi::schemas(),
        samplers::schemas(),
    ]
    .concat()
}

/// [`StereoLayout`] of every module type, from the schemas.
pub fn stereo_layouts() -> &'static HashMap<String, StereoLayout> {
    static LAYOUTS: LazyLock<HashMap<String, StereoLayout>> =
        LazyLock::new(|| modular_runtime::stereo_layouts_from_schemas(schema()));
    &LAYOUTS
}

/// Each module type's outputs that are not plain f32, by port name.
pub fn output_precisions() -> &'static HashMap<String, HashMap<String, OutputPrecision>> {
    static PRECISIONS: LazyLock<HashMap<String, HashMap<String, OutputPrecision>>> =
        LazyLock::new(|| {
            schema()
                .into_iter()
                .filter_map(|module| {
                    let ports: HashMap<String, OutputPrecision> = module
                        .outputs
                        .into_iter()
                        .filter(|output| output.precision != OutputPrecision::F32)
                        .map(|output| (output.name, output.precision))
                        .collect();
                    (!ports.is_empty()).then_some((module.name, ports))
                })
                .collect()
        });
    &PRECISIONS
}

/// Each module type's non-CV outputs (`gate` / `trig`), by port name.
pub fn output_types() -> &'static HashMap<String, HashMap<String, OutputType>> {
    static TYPES: LazyLock<HashMap<String, HashMap<String, OutputType>>> = LazyLock::new(|| {
        schema()
            .into_iter()
            .filter_map(|module| {
                let ports: HashMap<String, OutputType> = module
                    .outputs
                    .into_iter()
                    .filter(|output| output.output_type != OutputType::Cv)
                    .map(|output| (output.name, output.output_type))
                    .collect();
                (!ports.is_empty()).then_some((module.name, ports))
            })
            .collect()
    });
    &TYPES
}
