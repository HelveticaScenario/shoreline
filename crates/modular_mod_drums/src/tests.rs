//! Every lane of a drum sounds the same whether it runs alone or in a
//! group, whether it runs by block or sample by sample, and keeps sounding
//! across patch updates that regroup it.

use serde_json::{Value, json};

use modular_drums_dsp::group::ALONE;
use modular_runtime::Patch;

use modular_dsp_common::utils::rng::TEST_SEED_BASE;
use modular_runtime::params::DeserializedParams;
use modular_runtime::types::ProcessingMode;

const SR: f32 = 48_000.0;
const BLOCK: usize = 64;

/// The output drum `voice` gives when read as a signal itself.
fn default_port(voice: &str) -> String {
    let outputs = super::schemas()
        .into_iter()
        .find(|s| s.name == voice)
        .unwrap()
        .outputs;
    let default = outputs.iter().position(|o| o.default).unwrap_or(0);
    outputs[default].name.clone()
}

/// Every drum voice.
fn voices() -> Vec<String> {
    super::schemas().into_iter().map(|s| s.name).collect()
}

/// How a drum's trigger and accent are patched, reaching each way a block
/// input resolves.
#[derive(Clone, Copy, Debug)]
enum Wiring {
    /// A clock cable per lane, and a constant accent per lane.
    Poly,
    /// One clock cable across every lane.
    Broadcast,
    /// An accent mixing cables and constants.
    Mixed,
}

/// A drum of `lanes` lanes struck by a clock per lane, fast enough
/// that hits run into each other, with the accent varying across lanes;
/// the hi-hat's open hat is struck by a second clock, and its tuning varies
/// across lanes.
fn patch(voice: &str, lanes: usize, restart: bool) -> Patch {
    wired(voice, lanes, restart, Wiring::Poly, ProcessingMode::Block)
}

/// [`patch`], wired by `wiring`, with the drum running in `mode`.
fn wired(voice: &str, lanes: usize, restart: bool, wiring: Wiring, mode: ProcessingMode) -> Patch {
    let per_lane = |f: &dyn Fn(usize) -> Value| Value::Array((0..lanes).map(f).collect());
    let cable_at = |module: &str, lane: usize| json!({ "type": "cable", "module": module, "port": "output", "lane": lane });
    let cable = |module: &str| per_lane(&|lane| cable_at(module, lane));
    let accent = |lane: usize| json!([0.0, 5.0, 2.0, 3.7, 1.0, 4.4][lane % 6]);
    let trigger = if voice == "$tr808.hiHat" {
        "closed"
    } else {
        "trigger"
    };
    let mut params = json!({
        trigger: cable("clock"),
        "accent": per_lane(&accent),
        "restart": restart,
    });
    match wiring {
        Wiring::Poly => {}
        Wiring::Broadcast => params[trigger] = cable_at("clock", 0),
        Wiring::Mixed => {
            params["accent"] = per_lane(&|lane| {
                if lane % 2 == 0 {
                    cable_at("close", lane)
                } else {
                    accent(lane)
                }
            })
        }
    }
    if voice == "$tr808.hiHat" {
        params["open"] = cable("close");
        params["freq"] = per_lane(&|lane| json!([-0.35, 0.4, -1.2, 1.1, -0.35][lane % 5]));
    }
    let mut deserializers = std::collections::HashMap::new();
    crate::install_params_deserializers(&mut deserializers);
    let mut constructors = std::collections::HashMap::new();
    crate::install_constructors(&mut constructors);
    let layouts = modular_runtime::stereo_layouts_from_schemas(crate::schemas());

    let mut patch = Patch::new();
    let clock_freqs: Vec<f32> = (0..lanes).map(|l| -1.3 + 0.17 * l as f32).collect();
    let close_freqs: Vec<f32> = (0..lanes).map(|l| -2.1 + 0.23 * l as f32).collect();
    patch.sampleables.insert(
        "clock".to_string(),
        Box::new(TestPulse::new("clock", &clock_freqs, SR, BLOCK)),
    );
    patch.sampleables.insert(
        "close".to_string(),
        Box::new(TestPulse::new("close", &close_freqs, SR, BLOCK)),
    );
    let cached = deserializers[voice](params).expect("deserialize");
    patch
        .insert_modules_with(
            [(
                "drum".to_string(),
                voice.to_string(),
                DeserializedParams {
                    params: cached.params,
                    lane_count: cached.lane_count,
                    f64_inputs: false,
                    channels: 1,
                },
                mode,
            )],
            SR,
            BLOCK,
            &constructors,
            &layouts,
        )
        .expect("insert");
    patch
}

/// Minimal polyphonic square-wave source for drum grouping tests, avoiding a
/// dependency on `modular_mod_core`.
struct TestPulse {
    id: String,
    inc: Vec<f32>,
    phase: std::cell::UnsafeCell<Vec<f32>>,
    out: std::cell::UnsafeCell<modular_runtime::BlockPort>,
    processed: std::cell::Cell<usize>,
}

// SAFETY: Single-threaded test fixture.
unsafe impl Send for TestPulse {}
unsafe impl Sync for TestPulse {}

impl TestPulse {
    fn new(id: &str, pitches: &[f32], sample_rate: f32, block_size: usize) -> Self {
        let inc = pitches
            .iter()
            .map(|&p| modular_dsp_common::utils::voct_to_hz(p) / sample_rate)
            .collect::<Vec<_>>();
        Self {
            id: id.to_string(),
            phase: std::cell::UnsafeCell::new(vec![0.0; inc.len()]),
            out: std::cell::UnsafeCell::new(modular_runtime::BlockPort::new(block_size, inc.len())),
            inc,
            processed: std::cell::Cell::new(0),
        }
    }
}

impl modular_runtime::types::MessageHandler for TestPulse {}

impl modular_runtime::Sampleable for TestPulse {
    fn get_id(&self) -> &str {
        &self.id
    }
    fn get_module_type(&self) -> &str {
        "test_pulse"
    }
    fn connect(&self, _patch: &Patch) {}
    fn start_block(&self) {
        self.processed.set(0);
    }
    fn ensure_processed_to(&self, target: usize) {
        let start = self.processed.get();
        if target <= start {
            return;
        }
        unsafe {
            let phase = &mut *self.phase.get();
            let out = &mut *self.out.get();
            for i in start..target {
                let slot = out.slot_mut(i);
                for lane in 0..self.inc.len() {
                    slot[lane] = if phase[lane] < 0.5 { 5.0 } else { -5.0 };
                    phase[lane] = (phase[lane] + self.inc[lane]).fract();
                }
            }
        }
        self.processed.set(target);
    }
    fn ensure_processed(&self) {
        self.ensure_processed_to(BLOCK);
    }
    fn get_value_at(&self, _port: &str, lane: usize, index: usize) -> f32 {
        self.ensure_processed_to(index + 1);
        unsafe { (*self.out.get()).get(index, lane) }
    }
    fn processed_to(&self) -> usize {
        self.processed.get()
    }
    fn port_view(&self, _port: &str) -> Option<modular_runtime::types::PortView> {
        let out = unsafe { &*self.out.get() };
        Some(modular_runtime::types::PortView {
            data: out.as_ptr(),
            lanes: self.inc.len(),
            words: 1,
            processed: &self.processed,
        })
    }
    fn transfer_state_from(
        &self,
        old: &dyn modular_runtime::Sampleable,
        _ids: &dyn modular_runtime::types::PreviousIds,
    ) {
        if let Some(old) = old.as_any().downcast_ref::<TestPulse>() {
            unsafe {
                let src = &*old.phase.get();
                let dst = &mut *self.phase.get();
                let n = src.len().min(dst.len());
                dst[..n].copy_from_slice(&src[..n]);
            }
        }
    }
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
}

/// Connects `patch` and runs its patch-update hooks, as a patch update does.
fn start(patch: &Patch) {
    patch.connect_all();
    for module in patch.sampleables.values() {
        module.on_patch_update();
    }
}

/// `blocks` blocks of every lane's output, appended to `out`.
fn render(patch: &Patch, blocks: usize, out: &mut [Vec<f32>]) {
    render_by(patch, blocks, &[BLOCK], out);
}

/// [`render`], each block run up to each of `steps` in turn, the drum
/// first so its reads pull its sources.
fn render_by(patch: &Patch, blocks: usize, steps: &[usize], out: &mut [Vec<f32>]) {
    let port = default_port(patch.sampleables["drum"].get_module_type());
    for _ in 0..blocks {
        for module in patch.sampleables.values() {
            module.start_block();
        }
        for &step in steps {
            for id in ["drum", "clock", "close"] {
                patch.sampleables[id].ensure_processed_to(step);
            }
        }
        for (lane, samples) in out.iter_mut().enumerate() {
            samples
                .extend((0..BLOCK).map(|i| patch.sampleables["drum"].get_value_at(&port, lane, i)));
        }
    }
}

/// `blocks` blocks of every lane of a fresh drum.
fn fresh(voice: &str, lanes: usize, restart: bool, blocks: usize) -> Vec<Vec<f32>> {
    let patch = patch(voice, lanes, restart);
    start(&patch);
    let mut out = vec![Vec::new(); lanes];
    render(&patch, blocks, &mut out);
    out
}

fn same_bits(a: &[f32], b: &[f32]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits())
}

#[test]
fn lanes_sound_the_same_alone_and_in_groups() {
    let voices = voices();
    TEST_SEED_BASE.set(Some(0x5eed));
    for voice in voices.iter().map(String::as_str) {
        for lanes in [2, 3, 6] {
            for restart in [false, true] {
                let grouped = fresh(voice, lanes, restart, 20);
                ALONE.set(true);
                let alone = fresh(voice, lanes, restart, 20);
                ALONE.set(false);
                for (lane, (g, a)) in grouped.iter().zip(&alone).enumerate() {
                    assert!(
                        same_bits(g, a),
                        "{voice} lane {lane} of {lanes}, restart {restart}"
                    );
                    assert!(g.iter().any(|v| *v != 0.0), "{voice} lane {lane} silent");
                }
            }
        }
    }
}

#[test]
fn block_and_sample_paths_agree() {
    let voices = voices();
    TEST_SEED_BASE.set(Some(0x5eed));
    let run = |voice, lanes, wiring, mode, steps: &[usize]| {
        let patch = wired(voice, lanes, true, wiring, mode);
        start(&patch);
        let mut out = vec![Vec::new(); lanes];
        render_by(&patch, 8, steps, &mut out);
        out
    };
    for voice in voices.iter().map(String::as_str) {
        for lanes in [1, 3, 6] {
            for wiring in [Wiring::Poly, Wiring::Broadcast, Wiring::Mixed] {
                let by_sample = run(voice, lanes, wiring, ProcessingMode::Sample, &[BLOCK]);
                for steps in [&[BLOCK][..], &[1, 10, 11, 40, BLOCK]] {
                    let by_block = run(voice, lanes, wiring, ProcessingMode::Block, steps);
                    for (lane, (b, s)) in by_block.iter().zip(&by_sample).enumerate() {
                        assert!(
                            same_bits(b, s),
                            "{voice} lane {lane} of {lanes}, {wiring:?}, steps {steps:?}"
                        );
                        assert!(b.iter().any(|v| *v != 0.0), "{voice} lane {lane} silent");
                    }
                }
            }
        }
    }
}

#[test]
fn lanes_keep_sounding_as_updates_regroup_them() {
    let voices = voices();
    TEST_SEED_BASE.set(Some(0x5eed));
    const COUNTS: [usize; 5] = [6, 4, 1, 2, 6];
    const BLOCKS: usize = 8;
    for voice in voices.iter().map(String::as_str) {
        let whole = fresh(voice, 6, false, BLOCKS * COUNTS.len());
        let mut old = patch(voice, COUNTS[0], false);
        start(&old);
        // A lane sounds on unbroken from the start until an update drops
        // it.
        let mut kept = COUNTS[0];
        for (segment, &count) in COUNTS.iter().enumerate() {
            if segment > 0 {
                let new = patch(voice, count, false);
                for (id, module) in &new.sampleables {
                    module.transfer_state_from(
                        old.sampleables[id].as_ref(),
                        &modular_runtime::types::SameIds,
                    );
                }
                start(&new);
                old = new;
            }
            kept = kept.min(count);
            let mut out = vec![Vec::new(); count];
            render(&old, BLOCKS, &mut out);
            let span = segment * BLOCKS * BLOCK..(segment + 1) * BLOCKS * BLOCK;
            for (lane, samples) in out.iter().enumerate().take(kept) {
                assert!(
                    same_bits(samples, &whole[lane][span.clone()]),
                    "{voice} lane {lane} through {COUNTS:?}, segment {segment}"
                );
            }
        }
    }
}
