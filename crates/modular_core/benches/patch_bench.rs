//! Whole-patch benchmarks driven through the generated module wrappers, the
//! way the audio callback runs them: `start_block` on every module, then
//! `ensure_processed_to(block_size)` in producer-before-consumer order. Unlike
//! the per-module benches, these include cable reads, block-buffer copies and
//! wrapper dispatch, so they track engine overhead as well as DSP cost.
//!
//! Each case runs at several lane counts; polyphonic cables connect one
//! cable per lane.

use criterion::{BenchmarkId, Criterion, criterion_group, criterion_main};
use modular_core::Patch;
use modular_core::dsp::get_params_deserializers;
use modular_core::params::DeserializedParams;
use modular_core::types::{ProcessingMode, SampleBuffer, WavData};
use serde_json::{Value, json};
use std::sync::Arc;

const SR: f32 = 48000.0;
const BLOCK: usize = 64;
const LANES: [usize; 4] = [1, 4, 8, 16];

fn poly(base: f32, lanes: usize) -> Value {
    Value::Array(
        (0..lanes)
            .map(|lane| json!(base + lane as f32 * 0.07))
            .collect(),
    )
}

fn poly_cable(module: &str, port: &str, lanes: usize) -> Value {
    Value::Array(
        (0..lanes)
            .map(|lane| json!({ "type": "cable", "module": module, "port": port, "lane": lane }))
            .collect(),
    )
}

/// A connected all-Block patch plus its processing order (`modules` must
/// already list producers before consumers).
struct BenchPatch {
    patch: Patch,
    order: Vec<String>,
}

impl BenchPatch {
    fn new(modules: Vec<(String, &str, Value)>) -> Self {
        Self::with_mode(modules, ProcessingMode::Block)
    }

    /// Every module in `mode`; Sample mode is how feedback-cycle members run,
    /// one slot per call.
    fn with_mode(modules: Vec<(String, &str, Value)>, mode: ProcessingMode) -> Self {
        let deserializers = get_params_deserializers();
        let order: Vec<String> = modules.iter().map(|(id, _, _)| id.clone()).collect();
        let mut patch = Patch::new();
        let mut settlement = modular_core::insert_modules(
            &mut patch,
            modules.into_iter().map(|(id, module_type, params)| {
                let cached = deserializers[module_type](params).expect("deserialize");
                (
                    id,
                    module_type.to_string(),
                    DeserializedParams {
                        params: cached.params,
                        lane_count: cached.lane_count,
                        f64_inputs: false,
                        channels: 1,
                    },
                    mode,
                )
            }),
            SR,
            BLOCK,
        )
        .expect("insert");
        // Outputs a cable reads are connected, and so is every output of a
        // module no cable reads, so a chain's last module renders them all.
        let mut cables = Vec::new();
        for module in patch.sampleables.values() {
            module.collect_cables(&mut cables);
        }
        let sinks: Vec<(&str, &str)> = order
            .iter()
            .filter(|id| cables.iter().all(|cable| &cable.module != *id))
            .flat_map(|id| {
                let ports = patch.sampleables[id].port_names();
                ports.iter().map(move |port| (id.as_str(), *port))
            })
            .collect();
        patch.settle_connections(&mut settlement, sinks);
        patch.wav_data.insert("noise".into(), noise_wav());
        patch.wav_data.insert("table".into(), table_wav());
        patch.wav_data.insert("table2".into(), table_wav_b());
        for module in patch.sampleables.values() {
            module.prepare_resources(&patch.wav_data);
        }
        patch.connect_all();
        Self { patch, order }
    }

    fn process_block(&self) {
        for module in self.patch.sampleables.values() {
            module.start_block();
        }
        for id in &self.order {
            self.patch.sampleables[id].ensure_processed_to(BLOCK);
        }
    }
}

/// `$saw` into a chain of 32 `$lpf`s at a constant cutoff.
fn lpf_chain(lanes: usize) -> BenchPatch {
    let mut modules = vec![(
        "src".to_string(),
        "$saw",
        json!({ "freq": poly(0.0, lanes) }),
    )];
    for i in 0..32 {
        let (prev, port) = if i == 0 {
            ("src".to_string(), "output")
        } else {
            (format!("f{}", i - 1), "12db")
        };
        modules.push((
            format!("f{i}"),
            "$lpf",
            json!({ "input": poly_cable(&prev, port, lanes), "cutoff": 2.0, "resonance": 1.0 }),
        ));
    }
    BenchPatch::new(modules)
}

/// `$saw` into a 50-stage `$apf` whose cutoff an audio-rate `$sine` sweeps,
/// so its coefficients are recomputed every sample.
fn apf_swept_modules(lanes: usize) -> Vec<(String, &'static str, Value)> {
    vec![
        (
            "src".to_string(),
            "$saw",
            json!({ "freq": poly(0.0, lanes) }),
        ),
        (
            "lfo".to_string(),
            "$sine",
            json!({ "freq": poly(-2.0, lanes) }),
        ),
        (
            "apf".to_string(),
            "$apf",
            json!({
                "input": poly_cable("src", "output", lanes),
                "cutoff": poly_cable("lfo", "output", lanes),
                "stages": 50.0,
                "resonance": 2.0,
            }),
        ),
    ]
}

fn apf_swept(lanes: usize) -> BenchPatch {
    BenchPatch::new(apf_swept_modules(lanes))
}

/// [`apf_swept`] in Sample mode, as in a feedback cycle.
fn apf_swept_sample(lanes: usize) -> BenchPatch {
    BenchPatch::with_mode(apf_swept_modules(lanes), ProcessingMode::Sample)
}

/// `$saw` into a chain of 32 `$amp`s with a constant factor: almost no DSP,
/// so this measures per-module engine overhead.
fn amp_chain(lanes: usize) -> BenchPatch {
    let mut modules = vec![(
        "src".to_string(),
        "$saw",
        json!({ "freq": poly(0.0, lanes) }),
    )];
    for i in 0..32 {
        let prev = if i == 0 {
            "src".to_string()
        } else {
            format!("s{}", i - 1)
        };
        modules.push((
            format!("s{i}"),
            "$amp",
            json!({ "input": poly_cable(&prev, "output", lanes), "factor": 4.0 }),
        ));
    }
    BenchPatch::new(modules)
}

/// [`amp_chain`] with one cable among the constant factor lanes: inputs
/// that cannot be read in place, so block modules copy them out slot by slot.
fn amp_fallback(lanes: usize) -> BenchPatch {
    let mut modules = vec![(
        "src".to_string(),
        "$saw",
        json!({ "freq": poly(0.0, lanes) }),
    )];
    for i in 0..32 {
        let prev = if i == 0 {
            "src".to_string()
        } else {
            format!("s{}", i - 1)
        };
        let mut factor: Vec<Value> = (0..lanes).map(|_| json!(4.0)).collect();
        factor[0] = json!({ "type": "cable", "module": "src", "port": "output", "lane": 0 });
        modules.push((
            format!("s{i}"),
            "$amp",
            json!({ "input": poly_cable(&prev, "output", lanes), "factor": factor }),
        ));
    }
    BenchPatch::new(modules)
}

/// `$saw` into a chain of 32 `$remap`s with constant ranges: a cheap
/// per-sample module reading several constant inputs.
fn remap_chain(lanes: usize) -> BenchPatch {
    let mut modules = vec![(
        "src".to_string(),
        "$saw",
        json!({ "freq": poly(0.0, lanes) }),
    )];
    for i in 0..32 {
        let prev = if i == 0 {
            "src".to_string()
        } else {
            format!("r{}", i - 1)
        };
        modules.push((format!("r{i}"), "$remap", json!({ "input": poly_cable(&prev, "output", lanes), "inMin": -5.0, "inMax": 5.0, "outMin": -4.0, "outMax": 4.0 })));
    }
    BenchPatch::new(modules)
}

/// 160 cheap modules (`$remap`, `$clamp`, `$signal`, `$amp`) all
/// reading one `$saw`: the shape of a large live patch, where per-module
/// overhead and cache footprint add up.
fn wide_mix_modules(lanes: usize) -> Vec<(String, &'static str, Value)> {
    let mut modules = vec![(
        "src".to_string(),
        "$saw",
        json!({ "freq": poly(0.0, lanes) }),
    )];
    for i in 0..160 {
        let ty = ["$remap", "$clamp", "$signal", "$amp"][i % 4];
        let params = match ty {
            "$remap" => {
                json!({ "input": poly_cable("src", "output", lanes), "inMin": -5.0, "inMax": 5.0, "outMin": -4.0, "outMax": 4.0 })
            }
            "$clamp" => {
                json!({ "input": poly_cable("src", "output", lanes), "min": -1.0, "max": 1.0 })
            }
            "$signal" => json!({ "value": poly_cable("src", "output", lanes) }),
            _ => json!({ "input": poly_cable("src", "output", lanes), "factor": 4.0 }),
        };
        modules.push((format!("m{i}"), ty, params));
    }
    modules
}

fn wide_mix(lanes: usize) -> BenchPatch {
    BenchPatch::new(wide_mix_modules(lanes))
}

/// [`wide_mix`] with every module in Sample mode.
fn wide_mix_sample(lanes: usize) -> BenchPatch {
    BenchPatch::with_mode(wide_mix_modules(lanes), ProcessingMode::Sample)
}

/// 16 `$sine`s at constant pitches: LFOs and drones.
fn sine_bank(lanes: usize) -> BenchPatch {
    let modules = (0..16)
        .map(|i| {
            (
                format!("s{i}"),
                "$sine",
                json!({ "freq": poly(i as f32 * 0.25 - 2.0, lanes) }),
            )
        })
        .collect();
    BenchPatch::new(modules)
}

/// 16 `$sine`s with audio-rate exponential FM from one `$saw`.
fn sine_fm(lanes: usize) -> BenchPatch {
    let mut modules = vec![(
        "src".to_string(),
        "$saw",
        json!({ "freq": poly(-1.0, lanes) }),
    )];
    for i in 0..16 {
        modules.push((
            format!("s{i}"),
            "$sine",
            json!({
                "freq": poly(i as f32 * 0.25 - 2.0, lanes),
                "fm": poly_cable("src", "output", lanes),
                "fmMode": "exp",
            }),
        ));
    }
    BenchPatch::new(modules)
}

/// 8 copies of gate → `$adsr` → (`$saw` → `$lpf` with envelope cutoff →
/// envelope VCA) → `$mix`.
fn voices(lanes: usize) -> BenchPatch {
    let mut modules = Vec::new();
    for v in 0..8 {
        let id = |name: &str| format!("{name}{v}");
        modules.push((id("gate"), "$pulse", json!({ "freq": poly(-4.0, lanes) })));
        modules.push((
            id("env"),
            "$adsr",
            json!({
                "gate": poly_cable(&id("gate"), "output", lanes),
                "attack": 0.01, "decay": 0.2, "sustain": 2.0, "release": 0.3,
            }),
        ));
        modules.push((id("osc"), "$saw", json!({ "freq": poly(-1.0, lanes) })));
        modules.push((
            id("lpf"),
            "$lpf",
            json!({
                "input": poly_cable(&id("osc"), "output", lanes),
                "cutoff": poly_cable(&id("env"), "output", lanes),
                "resonance": 1.5,
            }),
        ));
        modules.push((
            id("vca"),
            "$amp",
            json!({
                "input": poly_cable(&id("lpf"), "12db", lanes),
                "factor": poly_cable(&id("env"), "output", lanes),
            }),
        ));
        modules.push((
            id("mix"),
            "$mix",
            json!({ "inputs": [poly_cable(&id("vca"), "output", lanes)] }),
        ));
    }
    BenchPatch::new(modules)
}

/// `$saw` into a chain of 8 `$comp`s with constant settings.
fn comp_chain(lanes: usize) -> BenchPatch {
    let mut modules = vec![(
        "src".to_string(),
        "$saw",
        json!({ "freq": poly(0.0, lanes) }),
    )];
    for i in 0..8 {
        let prev = if i == 0 {
            "src".to_string()
        } else {
            format!("c{}", i - 1)
        };
        modules.push((
            format!("c{i}"),
            "$comp",
            json!({
                "input": poly_cable(&prev, if i == 0 { "output" } else { "sample" }, lanes),
                "threshold": 2.0, "ratio": 4.0, "attack": 0.01, "release": 0.1,
                "makeup": 1.0, "inputGain": 0.5, "outputGain": -0.5,
            }),
        ));
    }
    BenchPatch::new(modules)
}

/// Two seconds of deterministic white noise at 48 kHz, for `$grains` and
/// `$granularSampler`.
fn noise_wav() -> Arc<WavData> {
    let mut state = 1u32;
    let samples = (0..96_000)
        .map(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 8) as f32 / 8_388_608.0 - 1.0
        })
        .collect();
    Arc::new(WavData::new(
        SampleBuffer::from_samples(vec![samples], 48_000.0),
        None,
    ))
}

/// A 64-frame wavetable of 2048-sample cycles, for `$wavetable`.
fn table_wav() -> Arc<WavData> {
    const SIZE: usize = 2048;
    let samples = (0..64)
        .flat_map(|frame| {
            (0..SIZE).map(move |i| {
                let phase = std::f32::consts::TAU * i as f32 / SIZE as f32;
                (phase * (1.0 + frame as f32 * 0.1)).sin() * 0.8
            })
        })
        .collect();
    Arc::new(WavData::new(
        SampleBuffer::from_samples(vec![samples], 48_000.0),
        Some(SIZE),
    ))
}

/// A 16-frame wavetable of 1024-sample cycles, paired with [`table_wav`] by
/// `$wavemorph`.
fn table_wav_b() -> Arc<WavData> {
    const SIZE: usize = 1024;
    let samples = (0..16)
        .flat_map(|frame| {
            (0..SIZE).map(move |i| {
                let phase = std::f32::consts::TAU * i as f32 / SIZE as f32;
                (phase.cos() + (phase * (2 + frame) as f32).cos() * 0.5) * 0.5
            })
        })
        .collect();
    Arc::new(WavData::new(
        SampleBuffer::from_samples(vec![samples], 48_000.0),
        Some(SIZE),
    ))
}

/// 4 `$grains` clouds (≈ 2.5, 10, 30 and 60 active grains per lane), each
/// gated by its own slow pulse.
fn grains(lanes: usize) -> BenchPatch {
    let mut modules = Vec::new();
    for (i, (density, length)) in [(2.5, 1.0), (10.0, 1.0), (10.0, 3.0), (20.0, 3.0)]
        .iter()
        .enumerate()
    {
        let gate = format!("gate{i}");
        modules.push((
            gate.clone(),
            "$pulse",
            json!({ "freq": poly(-6.0, lanes), "width": 4.5 }),
        ));
        modules.push((
            format!("grains{i}"),
            "$grains",
            json!({
                "wav": { "type": "wav_ref", "path": "noise", "channels": 1 },
                "pitch": poly(0.0, lanes),
                "gate": poly_cable(&gate, "output", lanes),
                "density": density,
                "length": length,
            }),
        ));
    }
    BenchPatch::new(modules)
}

/// 4 `$granularSampler` clouds, triggered at 5, 20, 80 and 320 Hz.
fn granular(lanes: usize) -> BenchPatch {
    let mut modules = Vec::new();
    for (i, rate) in [5.0f32, 20.0, 80.0, 320.0].iter().enumerate() {
        let trigger = format!("trigger{i}");
        modules.push((
            trigger.clone(),
            "$pulse",
            json!({ "freq": poly((rate / 261.625_58).log2(), lanes) }),
        ));
        modules.push((
            format!("grains{i}"),
            "$granularSampler",
            json!({
                "wav": { "type": "wav_ref", "path": "noise", "channels": 1 },
                "trigger": poly_cable(&trigger, "output", lanes),
            }),
        ));
    }
    BenchPatch::new(modules)
}

/// A `$saw` through a `$clockedDelay` in each quality, following the root
/// clock.
fn clocked_delays(lanes: usize) -> BenchPatch {
    let mut modules = vec![
        (
            "ROOT_CLOCK".to_string(),
            "_clock",
            json!({ "tempo": 120.0, "numerator": 4, "denominator": 4 }),
        ),
        (
            "saw".to_string(),
            "$saw",
            json!({ "freq": poly(0.0, lanes) }),
        ),
    ];
    for quality in ["digital", "vintage", "cleanTape", "dirtyTape"] {
        modules.push((
            format!("delay_{quality}"),
            "$clockedDelay",
            json!({
                "input": poly_cable("saw", "output", lanes),
                "quality": quality,
            }),
        ));
    }
    BenchPatch::new(modules)
}

/// 8 `$wavetable` oscillators: half at a fixed position, half scanned by an LFO.
fn wavetables(lanes: usize) -> BenchPatch {
    let mut modules = vec![(
        "lfo".to_string(),
        "$sine",
        json!({ "freq": poly(-5.0, lanes) }),
    )];
    for i in 0..8 {
        let position = if i % 2 == 0 {
            json!(2.0)
        } else {
            poly_cable("lfo", "output", lanes)
        };
        modules.push((
            format!("wt{i}"),
            "$wavetable",
            json!({
                "wav": { "type": "wav_ref", "path": "table", "channels": 1 },
                "pitch": poly(i as f32 * 0.3 - 1.0, lanes),
                "position": position,
            }),
        ));
    }
    BenchPatch::new(modules)
}

/// 8 `$wavemorph` oscillators between two tables: half at a fixed crossfade
/// and position, half swept by an LFO.
fn wavemorph_modules(lanes: usize) -> Vec<(String, &'static str, Value)> {
    let mut modules = vec![(
        "lfo".to_string(),
        "$sine",
        json!({ "freq": poly(-5.0, lanes) }),
    )];
    for i in 0..8 {
        let swept = if i % 2 == 0 {
            json!(2.0)
        } else {
            poly_cable("lfo", "output", lanes)
        };
        modules.push((
            format!("wm{i}"),
            "$wavemorph",
            json!({
                "wavA": { "type": "wav_ref", "path": "table", "channels": 1 },
                "wavB": { "type": "wav_ref", "path": "table2", "channels": 1 },
                "pitch": poly(i as f32 * 0.3 - 1.0, lanes),
                "crossfade": swept,
                "position": swept,
            }),
        ));
    }
    modules
}

fn wavemorphs(lanes: usize) -> BenchPatch {
    BenchPatch::new(wavemorph_modules(lanes))
}

fn wavemorphs_sample(lanes: usize) -> BenchPatch {
    BenchPatch::with_mode(wavemorph_modules(lanes), ProcessingMode::Sample)
}

/// 8 `$eq`s in series, 4 sections each: four at fixed settings, four with an
/// LFO sweeping a peak.
fn eqs(lanes: usize) -> BenchPatch {
    let mut modules = vec![
        (
            "src".to_string(),
            "$saw",
            json!({ "freq": poly(-1.0, lanes) }),
        ),
        ("lfo".to_string(), "$sine", json!({ "freq": -6.0 })),
    ];
    let mut prev = "src".to_string();
    for i in 0..8 {
        let id = format!("eq{i}");
        let sweep = if i % 2 == 0 {
            json!(1.0)
        } else {
            json!([{ "type": "cable", "module": "lfo", "port": "output", "lane": 0 }])
        };
        modules.push((
            id.clone(),
            "$eq",
            json!({
                "input": poly_cable(&prev, "output", lanes),
                "sections": [
                    { "type": "lowShelf", "freq": -2.0, "gain": 3.0 },
                    { "type": "peak", "freq": sweep, "gain": -6.0, "q": 2.0 },
                    { "type": "highShelf", "freq": 3.0, "gain": -4.0 },
                    { "type": "highpass", "freq": -3.0 },
                ],
            }),
        ));
        prev = id;
    }
    BenchPatch::new(modules)
}

/// 16 `_videoTap`s, one per slot, each reading a lane of a `$saw`.
fn video_taps(lanes: usize) -> BenchPatch {
    let mut modules = vec![(
        "src".to_string(),
        "$saw",
        json!({ "freq": poly(-1.0, lanes) }),
    )];
    for i in 0..16 {
        modules.push((
            format!("tap{i}"),
            "_videoTap",
            json!({
                "input": [{ "type": "cable", "module": "src", "port": "output", "lane": i % lanes }],
                "slot": i,
            }),
        ));
    }
    BenchPatch::new(modules)
}

/// `$saw` into a chain of 32 `$erratic`s. With `modulated`, speed follows an
/// `$sine` and a `$pulse` triggers the hold; otherwise every setting is a
/// constant.
fn erratic_chain(lanes: usize, modulated: bool) -> BenchPatch {
    let mut modules = vec![
        (
            "src".to_string(),
            "$saw",
            json!({ "freq": poly(0.0, lanes) }),
        ),
        (
            "lfo".to_string(),
            "$sine",
            json!({ "freq": poly(-4.0, lanes) }),
        ),
        (
            "gate".to_string(),
            "$pulse",
            json!({ "freq": poly(-3.0, lanes) }),
        ),
    ];
    for i in 0..32 {
        let prev = if i == 0 {
            "src".to_string()
        } else {
            format!("e{}", i - 1)
        };
        let mut params = json!({
            "input": poly_cable(&prev, "output", lanes),
            "amount": 0.5, "speed": 2.5, "bias": 1.0,
        });
        if modulated {
            params["speed"] = poly_cable("lfo", "output", lanes);
            params["trigger"] = poly_cable("gate", "output", lanes);
        }
        modules.push((format!("e{i}"), "$erratic", params));
    }
    BenchPatch::new(modules)
}

fn erratic_constant(lanes: usize) -> BenchPatch {
    erratic_chain(lanes, false)
}

fn erratic_modulated(lanes: usize) -> BenchPatch {
    erratic_chain(lanes, true)
}

type PatchBuilder = fn(usize) -> BenchPatch;

fn bench_patches(c: &mut Criterion) {
    let cases: &[(&str, PatchBuilder)] = &[
        ("sine_bank_16", sine_bank),
        ("sine_fm_16", sine_fm),
        ("wide_mix_sample_160", wide_mix_sample),
        ("remap_chain_32", remap_chain),
        ("wide_mix_160", wide_mix),
        ("amp_fallback_32", amp_fallback),
        ("amp_chain_32", amp_chain),
        ("lpf_chain_32", lpf_chain),
        ("apf_swept_50", apf_swept),
        ("apf_swept_sample_50", apf_swept_sample),
        ("voices_8", voices),
        ("comp_chain_8", comp_chain),
        ("grains_4", grains),
        ("granular_4", granular),
        ("clocked_delay_4", clocked_delays),
        ("wavetable_8", wavetables),
        ("wavemorph_8", wavemorphs),
        ("wavemorph_sample_8", wavemorphs_sample),
        ("eq_8", eqs),
        ("video_tap_16", video_taps),
        ("erratic_constant_32", erratic_constant),
        ("erratic_modulated_32", erratic_modulated),
    ];
    for &(name, build) in cases {
        let mut group = c.benchmark_group(name);
        for lanes in LANES {
            let patch = build(lanes);
            group.bench_with_input(BenchmarkId::from_parameter(lanes), &patch, |b, patch| {
                b.iter(|| patch.process_block())
            });
        }
        group.finish();
    }
}

criterion_group!(benches, bench_patches);
criterion_main!(benches);
