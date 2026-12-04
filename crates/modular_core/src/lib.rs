//! Modular synthesizer core facade.
//!
//! Re-exports the runtime, pattern engine, and all Shoreline module categories
//! behind a unified registry (`dsp::get_constructors`, `dsp::schema`, etc.).

pub use modular_pattern as pattern_system;
pub use modular_runtime::{
    ARGUMENT_SPANS_KEY, BlockPort, Buffer, BufferData, CachedParams, CloneableParams,
    DeserializedParams, ExternalClockState, LaneSum, LaneSumExt, Module, ModuleSchema, ModuleSpec,
    PORT_MAX_LANES, ParamsDeserializer, Patch, PatchGraph, PolyOutput, PolySignal, PolySignalExt,
    ProcessingMode, ROOT_ID, ROOT_OUTPUT_PORT, SampleBuffer, Sampleable, SampleableConstructor,
    SampleableMap, Settlement, Signal, SignalExt, SignalParamSchema, StereoLayout, Wav, WavData,
    block_input, block_port, bounds, drawing, fm, module_docs, module_state, param_errors, params,
    patch, poly, profiling, reference_category, strip_argument_spans, types,
};

pub mod dsp;

/// Convenience wrapper for [`Patch::insert_modules_with`] using the full
/// Shoreline module registry.
pub fn insert_modules(
    patch: &mut Patch,
    modules: impl IntoIterator<Item = (String, String, DeserializedParams, ProcessingMode)>,
    sample_rate: f32,
    block_size: usize,
) -> Result<Settlement, String> {
    patch.insert_modules_with(
        modules,
        sample_rate,
        block_size,
        &dsp::get_constructors(),
        dsp::stereo_layouts(),
    )
}

/// Convenience wrapper for [`Settlement::prepare_rebuilt_with`] using the full
/// Shoreline stereo layout table.
pub fn prepare_rebuilt(
    settlement: &Settlement,
    id: &str,
    params: &mut DeserializedParams,
) -> Result<ProcessingMode, String> {
    settlement.prepare_rebuilt_with(id, params, dsp::stereo_layouts())
}
