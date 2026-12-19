//! Core runtime types, polyphonic signals, block ports, patch graph execution,
//! profiling, and module schemas shared by all Shoreline module crates.

#[macro_use]
extern crate lazy_static;

pub use napi;

pub mod audio_in;
pub mod block_input;
pub mod block_port;
pub mod bounds;
pub mod drawing;
pub mod fm;
pub mod module_docs;
pub mod module_state;
pub mod param_errors;
pub mod params;
pub mod patch;
mod patch_structure;
pub mod poly;
pub mod profiling;
pub mod reference_category;
pub mod types;

pub use block_port::BlockPort;
pub use patch::{Patch, Settlement, StereoLayout, stereo_layouts_from_schemas};

pub use poly::{LaneSum, LaneSumExt, PORT_MAX_LANES, PolyOutput, PolySignal, PolySignalExt};

pub use params::{
    ARGUMENT_SPANS_KEY, CachedParams, CloneableParams, DeserializedParams, ParamsDeserializer,
    strip_argument_spans,
};

pub use types::{
    Buffer, BufferData, ExternalClockState, Module, ModuleSchema, ModuleSpec, PatchGraph,
    ProcessingMode, ROOT_ID, ROOT_OUTPUT_PORT, SampleBuffer, Sampleable, SampleableConstructor,
    SampleableMap, Signal, SignalExt, SignalParamSchema, Wav, WavData,
};
