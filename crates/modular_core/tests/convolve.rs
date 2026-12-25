//! `$convolve` in a patch: it renders a long response through every stage
//! without allocating, carries its tail across a patch update, and rings
//! the old response out when an update changes it.

mod block_common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::sync::Arc;

use block_common::{BLOCK_SIZE, assemble};
use modular_core::Patch;
use modular_core::types::{ProcessingMode, SameIds, SampleBuffer, WavData};
use serde_json::json;

thread_local! {
    static COUNTING: Cell<bool> = const { Cell::new(false) };
    static ALLOCATIONS: Cell<usize> = const { Cell::new(0) };
}

struct CountingAllocator;

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if COUNTING.with(Cell::get) {
            ALLOCATIONS.with(|n| n.set(n.get() + 1));
        }
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        if COUNTING.with(Cell::get) {
            ALLOCATIONS.with(|n| n.set(n.get() + 1));
        }
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

/// A stereo response long enough to reach every FFT stage, at a different
/// rate from the engine's: a decaying noise tail.
fn hall() -> Arc<WavData> {
    let rate = 44_100.0;
    let mut seed = 1u32;
    let mut side = |_| {
        (0..30_000)
            .map(|n| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let noise = (seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5;
                noise * (-(n as f32) / 8000.0).exp()
            })
            .collect()
    };
    let channels = vec![side(0), side(1)];
    Arc::new(WavData::new(
        SampleBuffer::from_samples(channels, rate),
        None,
    ))
}

fn patch(input: serde_json::Value, ir: &Arc<WavData>) -> Patch {
    patch_with(input, ir, false, None)
}

fn patch_with(
    input: serde_json::Value,
    ir: &Arc<WavData>,
    reverse: bool,
    length: Option<f64>,
) -> Patch {
    assemble(
        [
            ("src", "$saw", json!({ "freq": 0.0 }), ProcessingMode::Block),
            (
                "dut",
                "$convolve",
                json!({
                    "input": input,
                    "ir": { "type": "wav_ref", "path": "hall", "channels": 2 },
                    "reverse": reverse,
                    "length": length,
                }),
                ProcessingMode::Block,
            ),
        ],
        [("hall", Arc::clone(ir))],
    )
}

/// `blocks` blocks of `dut`'s output, left then right per sample.
fn render(patch: &Patch, blocks: usize) -> Vec<f32> {
    let mut out = Vec::with_capacity(blocks * BLOCK_SIZE * 2);
    render_to(patch, blocks, &mut out);
    out
}

/// Appends `blocks` blocks of `dut`'s output to `out`, which has room for
/// them, so rendering allocates nothing.
fn render_to(patch: &Patch, blocks: usize, out: &mut Vec<f32>) {
    let dut = &patch.sampleables["dut"];
    for _ in 0..blocks {
        for module in patch.sampleables.values() {
            module.start_block();
        }
        dut.ensure_processed_to(BLOCK_SIZE);
        for i in 0..BLOCK_SIZE {
            out.push(dut.get_value_at("output", 0, i));
            out.push(dut.get_value_at("output", 1, i));
        }
    }
}

#[test]
fn renders_without_allocating() {
    let ir = hall();
    let patch = patch(
        json!({ "type": "cable", "module": "src", "port": "output" }),
        &ir,
    );
    let blocks = 2 * 30_000 / BLOCK_SIZE;
    let mut out = Vec::with_capacity(blocks);
    ALLOCATIONS.with(|n| n.set(0));
    COUNTING.with(|c| c.set(true));
    let dut = &patch.sampleables["dut"];
    for _ in 0..blocks {
        for module in patch.sampleables.values() {
            module.start_block();
        }
        dut.ensure_processed_to(BLOCK_SIZE);
        out.push(dut.get_value_at("output", 0, 0));
    }
    COUNTING.with(|c| c.set(false));
    assert_eq!(ALLOCATIONS.with(Cell::get), 0);
    assert!(out.iter().all(|v| v.is_finite()));
    assert!(out.iter().any(|&v| v != 0.0));
}

/// A tail rung by the old patch keeps sounding from the new one, through
/// the response's last stage.
#[test]
fn tail_carries_across_a_patch_update() {
    let ir = hall();
    let old = patch(json!(5.0), &ir);
    render(&old, 1);
    let new = patch(json!(0.0), &ir);
    for (id, module) in &new.sampleables {
        module.transfer_state_from(old.sampleables[id].as_ref(), &SameIds);
    }
    new.connect_all();
    let out = render(&new, 20_000 / BLOCK_SIZE);
    assert!(out.iter().all(|v| v.is_finite()));
    assert!(out.iter().any(|&v| v.abs() > 1e-3));
}

/// `new`, prepared afresh as the engine hands a patch over, carrying
/// `old`'s state. `patch_with` settles a patch on its own first.
fn prepared(new: Patch) -> Patch {
    for module in new.sampleables.values() {
        module.prepare_resources(&new.wav_data);
    }
    new
}

fn swap(old: &Patch, new: &Patch) {
    for (id, module) in &new.sampleables {
        module.transfer_state_from(old.sampleables[id].as_ref(), &SameIds);
    }
    new.connect_all();
}

/// Patch updates that change the response ring the old tails out beside
/// the new one, and a change with every tail ringing cuts one, all without
/// allocating.
#[test]
fn a_changed_response_rings_out_without_allocating() {
    let ir = hall();
    let first = patch_with(json!(5.0), &ir, false, None);
    render(&first, 1);
    let next = [
        prepared(patch_with(json!(5.0), &ir, true, None)),
        prepared(patch_with(json!(5.0), &ir, false, Some(0.4))),
        prepared(patch_with(json!(5.0), &ir, true, Some(0.3))),
    ];
    let blocks = 20_000 / BLOCK_SIZE;
    let mut out = Vec::with_capacity((blocks + 2) * BLOCK_SIZE * 2);
    ALLOCATIONS.with(|n| n.set(0));
    COUNTING.with(|c| c.set(true));
    swap(&first, &next[0]);
    render_to(&next[0], 1, &mut out);
    swap(&next[0], &next[1]);
    render_to(&next[1], 1, &mut out);
    swap(&next[1], &next[2]);
    out.clear();
    render_to(&next[2], blocks, &mut out);
    COUNTING.with(|c| c.set(false));
    assert_eq!(ALLOCATIONS.with(Cell::get), 0);
    assert!(out.iter().all(|v| v.is_finite()));
    assert!(out.iter().any(|&v| v.abs() > 1e-3));
}
