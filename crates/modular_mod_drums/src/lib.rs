//! Drum voices modelled on classic drum machines, grouped by machine.

#[macro_use]
extern crate modular_derive;

use std::collections::HashMap;

use modular_runtime::params::ParamsDeserializer;
use modular_runtime::types::{ModuleSchema, SampleableConstructor};

mod input;
#[cfg(test)]
mod tests;
mod tr808;
mod tr909;

pub fn install_constructors(map: &mut HashMap<String, SampleableConstructor>) {
    tr808::install_constructors(map);
    tr909::install_constructors(map);
}

pub fn install_params_deserializers(map: &mut HashMap<String, ParamsDeserializer>) {
    tr808::install_params_deserializers(map);
    tr909::install_params_deserializers(map);
}

pub fn schemas() -> Vec<ModuleSchema> {
    let mut schemas = tr808::schemas();
    schemas.extend(tr909::schemas());
    schemas
}
