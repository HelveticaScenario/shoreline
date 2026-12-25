//! `_videoPlayhead` outputs its f64 value identically on the block and
//! per-sample paths without allocating.

mod block_common;

use block_common::*;
use modular_core::params::DeserializedParams;
use modular_core::patch::Patch;
use modular_core::types::ProcessingMode;
use serde_json::json;

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

#[test]
fn video_playhead_paths_agree() {
    check_paths_agree("_videoPlayhead", json!({ "value": 12.3456789 }));
    check_paths_agree("_videoPlayhead", json!({ "value": 100_000.0 + 1.0 / 3.0 }));
}

#[test]
fn video_playhead_paths_agree_at_f64_precision() {
    let exact = 100_000.0 + 1.0 / 3.0;
    assert_ne!(exact as f32 as f64, exact);

    let make = |mode: ProcessingMode| {
        let deserializers = modular_core::dsp::get_params_deserializers();
        let cached =
            deserializers["_videoPlayhead"](json!({ "value": exact })).expect("params deserialize");
        let mut patch = Patch::new();
        modular_core::insert_modules(
            &mut patch,
            vec![(
                "vp".to_string(),
                "_videoPlayhead".to_string(),
                DeserializedParams {
                    params: cached.params,
                    lane_count: cached.lane_count,
                    f64_inputs: false,
                    channels: 1,
                },
                mode,
            )],
            SAMPLE_RATE,
            BLOCK_SIZE,
        )
        .expect("module constructs");
        patch.connect_all();
        patch
    };

    let block_patch = make(ProcessingMode::Block);
    let sample_patch = make(ProcessingMode::Sample);
    for p in [&block_patch, &sample_patch] {
        for m in p.sampleables.values() {
            m.start_block();
        }
        for m in p.sampleables.values() {
            m.ensure_processed();
        }
    }
    let b = &block_patch.sampleables["vp"];
    let s = &sample_patch.sampleables["vp"];
    for slot in 0..BLOCK_SIZE {
        let bv = b.get_value_at_f64("output", 0, slot);
        let sv = s.get_value_at_f64("output", 0, slot);
        assert_eq!(bv.to_bits(), sv.to_bits(), "slot {slot}: {bv} != {sv}");
        assert!((bv - exact).abs() < 1e-9, "slot {slot}: {bv} != {exact}");
    }
}

#[test]
fn allocation_free() {
    assert_eq!(
        allocations_while_rendering("_videoPlayhead", json!({ "value": 42.5 })),
        0
    );
}
