//! Shared integration-test helpers for `modular_core`.
//!
//! Each test file uses the parts it needs, so items unused by a given test
//! binary are expected.
#![allow(dead_code)]

use std::collections::HashMap;

use modular_core::dsp::{get_constructors, get_params_deserializers};
use modular_core::params::{DeserializedParams, strip_argument_spans};
use modular_core::patch::{Patch, Settlement};
use modular_core::types::{ModuleSpec, PatchGraph, ProcessingMode, Sampleable};
use serde_json::Value;

pub(crate) const SAMPLE_RATE: f32 = 48000.0;
pub(crate) const DEFAULT_PORT: &str = "output";
/// `$sine`'s default output.
pub(crate) const SINE_PORT: &str = "sin";
/// Block size the module and patch helpers construct with. The per-sample
/// helpers walk every slot of a block between `start_block` calls.
pub(crate) const TEST_BLOCK_SIZE: usize = 1;

/// `module_type`'s params read from `params`, for a one-channel module.
pub(crate) fn try_deserialize(
    module_type: &str,
    params: Value,
) -> Result<DeserializedParams, String> {
    let deserializer = get_params_deserializers()
        .get(module_type)
        .copied()
        .ok_or_else(|| format!("Unknown module type: {module_type}"))?;
    let cached = deserializer(params).map_err(|e| e.to_string())?;
    Ok(DeserializedParams {
        params: cached.params,
        lane_count: cached.lane_count,
        f64_inputs: false,
        channels: 1,
    })
}

/// Like [`try_deserialize`], panicking on bad params.
pub(crate) fn deserialize(module_type: &str, params: Value) -> DeserializedParams {
    try_deserialize(module_type, params)
        .unwrap_or_else(|e| panic!("params for '{module_type}': {e}"))
}

/// A patch of `(id, module_type, params, mode)` modules, constructed but not
/// yet connected, as a patch update builds them, with what building them
/// settled. Panics on bad params; the `Err` is what construction refused.
pub(crate) fn insert<'a>(
    modules: impl IntoIterator<Item = (&'a str, &'a str, Value, ProcessingMode)>,
    sample_rate: f32,
    block_size: usize,
) -> Result<(Patch, Settlement), String> {
    let mut patch = Patch::new();
    let settlement = modular_core::insert_modules(
        &mut patch,
        modules.into_iter().map(|(id, module_type, params, mode)| {
            (
                id.to_string(),
                module_type.to_string(),
                deserialize(module_type, params),
                mode,
            )
        }),
        sample_rate,
        block_size,
    )?;
    Ok((patch, settlement))
}

/// Build a fully connected `Patch` from a `PatchGraph` for testing.
/// Mirrors what the app does for a fresh patch with no prior state to transfer
pub(crate) fn from_graph(
    graph: &PatchGraph,
    sample_rate: f32,
    block_size: usize,
    mode_map: &HashMap<String, ProcessingMode>,
) -> Result<Patch, String> {
    let modules = graph
        .modules
        .iter()
        .map(|m| {
            let params = try_deserialize(&m.module_type, strip_argument_spans(m.params.clone()))
                .map_err(|e| format!("Failed to deserialize params for {}: {e}", m.id))?;
            let mode = mode_map
                .get(&m.id)
                .copied()
                .unwrap_or(ProcessingMode::Block);
            Ok((m.id.clone(), m.module_type.clone(), params, mode))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let mut patch = Patch::new();
    modular_core::insert_modules(&mut patch, modules, sample_rate, block_size)?;
    patch.rebuild_message_listeners();
    patch.connect_all();
    Ok(patch)
}

/// A `PatchGraph` of `(id, module_type, params)` modules.
pub(crate) fn make_graph(modules: Vec<(&str, &str, Value)>) -> PatchGraph {
    PatchGraph {
        modules: modules
            .into_iter()
            .map(|(id, module_type, params)| ModuleSpec {
                id: id.to_string(),
                module_type: module_type.to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params,
            })
            .collect(),
        module_id_remaps: None,
        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    }
}

/// Process one frame (one sample at `block_size = 1`) of the whole patch:
/// reset every cursor, then advance every module, as the audio callback does.
pub(crate) fn process_frame(patch: &Patch) {
    for module in patch.sampleables.values() {
        module.start_block();
    }
    for module in patch.sampleables.values() {
        module.ensure_processed();
    }
}

/// `frames` samples of every output of `read`, by port, from a patch of
/// `(id, module_type, params)` modules run one sample at a time.
pub(crate) fn render_ports(
    modules: Vec<(&str, &str, Value)>,
    sample_rate: f32,
    frames: usize,
    read: &str,
) -> Vec<(&'static str, Vec<f32>)> {
    let patch = from_graph(&make_graph(modules), sample_rate, 1, &HashMap::new()).unwrap();
    let module = &patch.sampleables[read];
    let mut out: Vec<(&str, Vec<f32>)> = module
        .port_names()
        .iter()
        .map(|port| (*port, Vec::new()))
        .collect();
    for _ in 0..frames {
        process_frame(&patch);
        for (port, samples) in &mut out {
            samples.push(module.get_value_at(port, 0, 0));
        }
    }
    out
}

/// The largest magnitude among `samples`; infinite if any is not finite.
pub(crate) fn finite_peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0f32, |peak, v| {
        if v.is_finite() {
            peak.max(v.abs())
        } else {
            f32::INFINITY
        }
    })
}

/// A mini-notation payload shaped like what `$(source)` emits on the DSL
/// side: `$cycle` takes a parsed payload, never a bare string.
pub(crate) fn mini_payload(source: &str) -> Value {
    let parsed = modular_core::dsp::seq::seq_value::ParsedPatternPayload::parse_for_test(source);
    serde_json::to_value(&parsed).expect("payload should serialize")
}

/// Build the wire shape the TS builders emit for
/// `$(sources[0]).scale(scale).trans.<modes[0]>(sources[1])…`.
/// Each source is a `ParsedPatternPayload` (`{ ast, source, all_spans }`).
pub(crate) fn sp_payload(sources: &[&str], scale: &str, modes: Vec<&str>) -> Value {
    let mut pattern = serde_json::json!({
        "__kind": "ScalePattern",
        "pattern": mini_payload(sources[0]),
        "scale": scale,
        "argument_spans": [],
    });
    for (rhs, mode) in sources[1..].iter().zip(modes) {
        pattern = serde_json::json!({
            "__kind": "TransPattern",
            "pattern": pattern,
            "rhs": mini_payload(rhs),
            "mode": mode,
            "argument_spans": [],
        });
    }
    pattern
}

/// A module of `module_type` from the constructor registry, built in Block
/// mode at [`SAMPLE_RATE`] and [`TEST_BLOCK_SIZE`].
pub(crate) fn make_module(module_type: &str, id: &str, params: Value) -> Box<dyn Sampleable> {
    get_constructors()
        .get(module_type)
        .unwrap_or_else(|| panic!("no constructor for '{module_type}'"))(
        id,
        SAMPLE_RATE,
        deserialize(module_type, params),
        TEST_BLOCK_SIZE,
        ProcessingMode::Block,
    )
    .unwrap_or_else(|e| panic!("constructor for '{module_type}' failed: {e}"))
}

/// Per-sample cursor that hides block boundaries from tests. Each `tick()`
/// returns the slot index to read; when the cursor wraps past
/// `TEST_BLOCK_SIZE`, it triggers a fresh `start_block` + `ensure_processed`
/// on the module.
pub(crate) struct Stepper {
    slot: usize,
}

impl Stepper {
    pub(crate) fn new() -> Self {
        // Out of range, so the first tick starts a block.
        Self {
            slot: TEST_BLOCK_SIZE,
        }
    }

    /// Advance one sample. Returns the slot index to read this frame's
    /// outputs from. Multiple reads in the same frame (e.g. L+R of a stereo
    /// output) share the returned slot.
    pub(crate) fn tick(&mut self, module: &dyn Sampleable) -> usize {
        if self.slot >= TEST_BLOCK_SIZE {
            module.start_block();
            module.ensure_processed();
            self.slot = 0;
        }
        let s = self.slot;
        self.slot += 1;
        s
    }
}

/// Advance N samples and collect the first lane of `output`.
pub(crate) fn collect_samples(module: &dyn Sampleable, n: usize) -> Vec<f32> {
    collect_lane(module, 0, n)
}

/// Collect N samples from a specific lane of `output`.
pub(crate) fn collect_lane(module: &dyn Sampleable, lane: usize, n: usize) -> Vec<f32> {
    collect_port(module, DEFAULT_PORT, lane, n)
}

/// Collect N samples from a specific lane of `port`.
pub(crate) fn collect_port(module: &dyn Sampleable, port: &str, lane: usize, n: usize) -> Vec<f32> {
    let mut s = Stepper::new();
    (0..n)
        .map(|_| {
            let slot = s.tick(module);
            module.get_value_at(port, lane, slot)
        })
        .collect()
}

/// Advance N samples and return the last sample of lane 0 of
/// `DEFAULT_PORT`.
pub(crate) fn settle_and_read(module: &dyn Sampleable, n: usize) -> f32 {
    assert!(n > 0, "settle_and_read needs at least one tick");
    let mut s = Stepper::new();
    let mut slot = 0;
    for _ in 0..n {
        slot = s.tick(module);
    }
    module.get_value_at(DEFAULT_PORT, 0, slot)
}

pub(crate) fn min_max(samples: &[f32]) -> (f32, f32) {
    let mn = samples.iter().cloned().fold(f32::INFINITY, f32::min);
    let mx = samples.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
    (mn, mx)
}

pub(crate) fn approx_eq(a: f32, b: f32, tol: f32) -> bool {
    (a - b).abs() <= tol
}
