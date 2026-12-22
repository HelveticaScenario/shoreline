//! The clock's triggers fire on the very sample a `$cycle` reading its
//! playhead starts a step.

use std::collections::HashMap;

use modular_core::patch::Patch;
use modular_core::types::{ExternalClockState, ProcessingMode, SameIds};
use serde_json::json;

mod common;
use common::*;

/// A clock beside patterns of one step per beat, per PPQ step and per bar,
/// the last two repeating every three bars.
fn build(tempo: f64, (n, d): (u32, u32), rate: f32, block: usize, mode: ProcessingMode) -> Patch {
    let ppq = 48 * n / d;
    let ids = ["ROOT_CLOCK", "beat", "ppq", "bar"];
    let mode_map: HashMap<_, _> = ids.iter().map(|id| (id.to_string(), mode)).collect();
    let graph = make_graph(vec![
        (
            "ROOT_CLOCK",
            "_clock",
            json!({ "tempo": tempo, "numerator": n, "denominator": d }),
        ),
        (
            "beat",
            "$cycle",
            json!({ "pattern": mini_payload(&format!("0*{n}")) }),
        ),
        (
            "ppq",
            "$cycle",
            json!({ "pattern": mini_payload(&format!("0*{ppq}")), "ribbon": [0.0, 3.0] }),
        ),
        (
            "bar",
            "$cycle",
            json!({ "pattern": mini_payload("0"), "ribbon": [0.0, 3.0] }),
        ),
    ]);
    from_graph(&graph, rate, block, &mode_map).unwrap()
}

const PAIRS: [(&str, &str); 3] = [
    ("beatTrigger", "beat"),
    ("ppqTrigger", "ppq"),
    ("barTrigger", "bar"),
];

/// Watches each clock trigger beside the pattern it should match.
#[derive(Default)]
struct Watch {
    frame: usize,
    high: [[bool; 2]; 3],
    rises: [usize; 3],
}

impl Watch {
    fn run(&mut self, patch: &Patch, block: usize, blocks: usize, name: &str) {
        let clock = &patch.sampleables["ROOT_CLOCK"];
        for _ in 0..blocks {
            process_frame(patch);
            for slot in 0..block {
                for (k, (port, pattern)) in PAIRS.iter().enumerate() {
                    let high = [
                        clock.get_value_at(port, 0, slot) > 2.5,
                        patch.sampleables[*pattern].get_value_at("trig", 0, slot) > 2.5,
                    ];
                    let rose = [0, 1].map(|i| high[i] && !self.high[k][i]);
                    assert_eq!(rose[0], rose[1], "{port} at {}, {name}", self.frame);
                    self.rises[k] += rose[0] as usize;
                    self.high[k] = high;
                }
                self.frame += 1;
            }
        }
    }
}

const METERS: [(u32, u32); 6] = [(4, 4), (3, 4), (5, 4), (6, 8), (7, 8), (11, 8)];

fn samples_per_bar(tempo: f64, (n, d): (u32, u32), rate: f32) -> f64 {
    rate as f64 * 60.0 / tempo * n as f64 * 4.0 / d as f64
}

fn check(
    tempo: f64,
    meter: (u32, u32),
    rate: f32,
    block: usize,
    mode: ProcessingMode,
    bars: usize,
) {
    let name = format!("{tempo} BPM, {meter:?}, {rate} Hz, {mode:?} × {block}");
    let patch = build(tempo, meter, rate, block, mode);
    // Stops inside the last PPQ step.
    let frames = (samples_per_bar(tempo, meter, rate) * bars as f64) as usize - 200;
    let mut watch = Watch::default();
    watch.run(&patch, block, frames / block, &name);
    let (n, d) = meter;
    let per_bar = [n, 48 * n / d, 1].map(|steps| steps as usize * bars);
    assert_eq!(watch.rises, per_bar, "{name}");
}

#[test]
fn triggers_land_on_pattern_steps() {
    for rate in [44_100.0, 48_000.0, 96_000.0] {
        for meter in [(4, 4), (5, 4), (7, 8)] {
            for tempo in [100.0, 133.3, 174.0] {
                check(tempo, meter, rate, 64, ProcessingMode::Block, 4);
            }
        }
    }
    check(125.0, (4, 4), 48_000.0, 64, ProcessingMode::Sample, 4);
    check(125.0, (4, 4), 48_000.0, 1, ProcessingMode::Block, 4);
}

#[test]
fn triggers_stay_on_pattern_steps_through_tempo_edits() {
    let rate = 48_000.0;
    for meter in METERS {
        let mut patch = build(120.0, meter, rate, 1, ProcessingMode::Block);
        let mut watch = Watch::default();
        watch.run(&patch, 1, 30_011, "120 BPM");
        for tempo in [97.3, 240.0, 60.0, 128.0, 120.0] {
            let next = build(tempo, meter, rate, 1, ProcessingMode::Block);
            for (id, module) in &next.sampleables {
                module.transfer_state_from(patch.sampleables[id].as_ref(), &SameIds);
            }
            next.connect_all();
            patch = next;
            let name = format!("{tempo} BPM, {meter:?}");
            watch.run(&patch, 1, 100_003, &name);
        }
    }
}

#[test]
fn triggers_follow_an_external_timeline_onto_pattern_steps() {
    let rate = 48_000.0;
    for meter in METERS {
        for tempo in [90.0, 120.0, 125.0, 128.0] {
            let patch = build(tempo, meter, rate, 1, ProcessingMode::Block);
            let bar = samples_per_bar(tempo, meter, rate);
            let mut watch = Watch::default();
            for frame in 0..(bar * 5.0) as usize - 200 {
                let bars = 1.0 / bar + frame as f64 / bar;
                patch.sampleables["ROOT_CLOCK"].sync_external_clock(ExternalClockState {
                    bar_phase: bars.fract(),
                    bpm: tempo,
                    bar_index: Some(bars as u64),
                    time_signature: Some(meter),
                });
                watch.run(&patch, 1, 1, &format!("{tempo} BPM, {meter:?}"));
            }
            let (n, d) = meter;
            assert_eq!(watch.rises, [n, 48 * n / d, 1].map(|s| s as usize * 5));
        }
    }
}

/// In every meter, each PPQ step fires once, on the first sample to reach it,
/// so one that shares a beat fires with it.
#[test]
fn ppq_steps_fire_on_time_in_any_meter() {
    let rate = 48_000.0;
    // At 480 BPM every PPQ step falls exactly on a sample. A bar can cut its
    // last step short, but at these tempos never as short as a trigger.
    for tempo in [480.0, 555.5] {
        for meter in (1..=16).flat_map(|n| (1..=24).map(move |d| (n, d))) {
            let clock = make_module(
                "_clock",
                "clock",
                json!({ "tempo": tempo, "numerator": meter.0, "denominator": meter.1 }),
            );
            let (n, d) = (meter.0 as f64, meter.1 as f64);
            let bar = samples_per_bar(tempo, meter, rate);
            let ports = [("beatTrigger", n), ("ppqTrigger", 48.0 * n / d)];
            let mut rises = [Vec::new(), Vec::new()];
            let mut high = [false; 2];
            for sample in 0..(bar * 2.0) as usize - 1 {
                clock.start_block();
                clock.ensure_processed();
                for (k, (port, _)) in ports.iter().enumerate() {
                    let now = clock.get_value_at(port, 0, 0) > 2.5;
                    if now && !high[k] {
                        rises[k].push(sample);
                    }
                    high[k] = now;
                }
            }
            for (rises, (port, steps)) in rises.iter().zip(ports) {
                let per_bar = (steps - 1e-9).ceil() as usize;
                let starts: Vec<f64> = (0..2 * per_bar)
                    .map(|i| ((i / per_bar) as f64 + (i % per_bar) as f64 / steps) * bar)
                    .collect();
                let name = format!("{port}, {meter:?}, {tempo} BPM");
                assert_eq!(rises.len(), starts.len(), "{name}");
                for (i, (&rise, start)) in rises.iter().zip(starts).enumerate() {
                    // The first sample is one sample into the first bar.
                    let late = (rise + 1) as f64 - start;
                    assert!(
                        (-0.01..1.01).contains(&late),
                        "step {i} is {late} samples late, {name}"
                    );
                }
            }
            for beat in 0..2 * meter.0 as usize {
                let in_bar = beat as u32 % meter.0;
                // Beats after the downbeat that start on a PPQ step.
                if in_bar > 0 && (in_bar * 48).is_multiple_of(meter.1) {
                    let rise = rises[0][beat];
                    assert!(
                        rises[1].contains(&rise),
                        "beat {beat} at {rise} has no PPQ trigger, {meter:?}, {tempo} BPM"
                    );
                }
            }
        }
    }
}
