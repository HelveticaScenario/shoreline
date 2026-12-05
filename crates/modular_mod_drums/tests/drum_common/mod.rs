//! Shared helpers for the `$tr808.*` and `$tr909.*` behavioural tests: building
//! a voice, rendering it, and measuring what it renders.
//!
//! Each test file uses the parts it needs, so items unused by a given test
//! binary are expected. The `$mi.*` tests share this file, so the module
//! registry is the crate under test that each test binary names `registry`.
#![allow(dead_code)]

use modular_dsp_common::utils::rng::TEST_SEED_BASE;
use modular_runtime::Patch;

use modular_runtime::params::DeserializedParams;
use modular_runtime::types::{ProcessingMode, Sampleable};
use serde_json::{Value, json};

pub(crate) const SR: f32 = 48_000.0;

/// Every module seeds its noise from this, so each run draws the same noise.
pub(crate) const SEED: u64 = 0x5eed;

/// V/Oct for `hz`, 0 V at C4.
pub(crate) fn voct(hz: f32) -> f32 {
    (hz / 261.625_58).log2()
}

pub(crate) fn make(module_type: &str, params: Value, sample_rate: f32) -> Box<dyn Sampleable> {
    TEST_SEED_BASE.set(Some(SEED));
    let cached = deserializers()[module_type](params)
        .unwrap_or_else(|e| panic!("params for {module_type}: {e}"));
    constructors()[module_type](
        "drum",
        sample_rate,
        DeserializedParams {
            params: cached.params,
            lane_count: cached.lane_count,
            f64_inputs: false,
            channels: 1,
        },
        1,
        ProcessingMode::Block,
    )
    .unwrap_or_else(|e| panic!("construct {module_type}: {e}"))
}

/// Render `secs` of `output` at `sample_rate` with `params`.
pub(crate) fn render_from(
    module_type: &str,
    params: Value,
    output: &str,
    secs: f32,
    sample_rate: f32,
) -> Vec<f32> {
    let m = make(module_type, params, sample_rate);
    (0..(secs * sample_rate) as usize)
        .map(|_| {
            m.start_block();
            m.ensure_processed();
            m.get_value_at(output, 0, 0)
        })
        .collect()
}

/// Render `secs` of output at `sample_rate` with `params` plus a held 5 V trigger.
pub(crate) fn render_at(
    module_type: &str,
    mut params: Value,
    secs: f32,
    sample_rate: f32,
) -> Vec<f32> {
    params["trigger"] = json!(5.0);
    render_from(module_type, params, "output", secs, sample_rate)
}

pub(crate) fn render(module_type: &str, params: Value, secs: f32) -> Vec<f32> {
    render_at(module_type, params, secs, SR)
}

/// Render `secs` of `output` with `params` and a `$pulse` clock on each
/// `(port, hz)`, and return it with the sample index of each edge of the
/// first clock.
pub(crate) fn render_clocks(
    module_type: &str,
    mut params: Value,
    clocks: &[(&str, f32)],
    output: &str,
    secs: f32,
) -> (Vec<f32>, Vec<usize>) {
    const BLOCK: usize = 64;
    let mut patch = Patch::new();
    for (k, &(port, hz)) in clocks.iter().enumerate() {
        let id = format!("clock{k}");
        params[port] = json!({ "type": "cable", "module": id, "port": "output", "lane": 0 });
        patch.sampleables.insert(
            id.clone(),
            Box::new(TestPulse::new(&id, &[voct(hz)], SR, BLOCK)),
        );
    }
    let deserializers = deserializers();
    TEST_SEED_BASE.set(Some(SEED));
    let cached = deserializers[module_type](params).unwrap();
    patch
        .insert_modules_with(
            [(
                "drum".to_string(),
                module_type.to_string(),
                DeserializedParams {
                    params: cached.params,
                    lane_count: cached.lane_count,
                    f64_inputs: false,
                    channels: 1,
                },
                ProcessingMode::Block,
            )],
            SR,
            BLOCK,
            &constructors(),
            &layouts(),
        )
        .unwrap();
    patch.connect_all();
    let ids: Vec<String> = (0..clocks.len()).map(|k| format!("clock{k}")).collect();
    let drum = &patch.sampleables["drum"];
    let (mut x, mut strikes, mut prev) = (Vec::new(), Vec::new(), 0.0);
    for _ in 0..(secs * SR) as usize / BLOCK {
        for id in &ids {
            patch.sampleables[id].start_block();
        }
        drum.start_block();
        for id in &ids {
            patch.sampleables[id].ensure_processed_to(BLOCK);
        }
        drum.ensure_processed_to(BLOCK);
        let first = &patch.sampleables[&ids[0]];
        for i in 0..BLOCK {
            let gate = first.get_value_at("output", 0, i);
            if prev < 1.0 && gate >= 1.0 {
                strikes.push(x.len());
            }
            prev = gate;
            x.push(drum.get_value_at(output, 0, i));
        }
    }
    (x, strikes)
}

/// Asserts a voice with `params`, none of which strike it, keeps each of
/// `outputs` at exactly 0 V.
pub(crate) fn assert_silent_until_struck(module_type: &str, params: Value, outputs: &[&str]) {
    let m = make(module_type, params, SR);
    for _ in 0..4800 {
        m.start_block();
        m.ensure_processed();
        for output in outputs {
            assert_eq!(m.get_value_at(output, 0, 0), 0.0, "{module_type} {output}");
        }
    }
}

pub(crate) fn peak(x: &[f32]) -> f32 {
    x.iter().fold(0.0, |m, v| m.max(v.abs()))
}

/// Root-mean-square level of `x`.
pub(crate) fn rms(x: &[f32]) -> f32 {
    (x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32).sqrt()
}

/// Largest change between neighbouring samples.
pub(crate) fn max_step(x: &[f32]) -> f32 {
    x.windows(2).fold(0.0, |m, w| m.max((w[1] - w[0]).abs()))
}

/// Mean frequency from upward zero crossings between `from` and `to` seconds.
pub(crate) fn crossing_hz(x: &[f32], from: f32, to: f32, sample_rate: f32) -> f32 {
    let ups: Vec<usize> = ((from * sample_rate) as usize..(to * sample_rate) as usize)
        .filter(|&i| x[i - 1] <= 0.0 && x[i] > 0.0)
        .collect();
    (ups.len() - 1) as f32 * sample_rate / (ups[ups.len() - 1] - ups[0]) as f32
}

/// Seconds to fall 60 dB, from a log-linear fit of 25 ms block peaks lying
/// between −20 and −60 dB of the hit's peak.
pub(crate) fn t60(x: &[f32], sample_rate: f32) -> f32 {
    let block = (0.025 * sample_rate) as usize;
    let top = peak(x);
    let points: Vec<(f32, f32)> = x
        .chunks(block)
        .enumerate()
        .map(|(i, c)| {
            let t = (i as f32 + 0.5) * block as f32 / sample_rate;
            (t, 20.0 * (peak(c) / top).log10())
        })
        .filter(|&(t, db)| t > 0.05 && db < -20.0 && db > -60.0)
        .collect();
    let n = points.len() as f32;
    let (st, sd) = points
        .iter()
        .fold((0.0, 0.0), |(st, sd), &(t, d)| (st + t, sd + d));
    let (mt, md) = (st / n, sd / n);
    let (num, den) = points.iter().fold((0.0, 0.0), |(num, den), &(t, d)| {
        (num + (t - mt) * (d - md), den + (t - mt) * (t - mt))
    });
    -60.0 / (num / den)
}

/// Power of `x` at `hz` (Goertzel), normalised by length.
pub(crate) fn power_at(x: &[f32], hz: f32, sample_rate: f32) -> f32 {
    let w = std::f32::consts::TAU * hz / sample_rate;
    let (c, mut s1, mut s2) = (2.0 * w.cos(), 0.0f32, 0.0f32);
    for &v in x {
        let s0 = v + c * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    (s1 * s1 + s2 * s2 - c * s1 * s2) / (x.len() * x.len()) as f32
}

/// Share of `x`'s energy that `filter` keeps, run over it four times.
fn energy_through(x: &[f32], mut filter: impl FnMut(&mut [f32])) -> f32 {
    let mut y = x.to_vec();
    for _ in 0..4 {
        filter(&mut y);
    }
    y.iter().map(|v| v * v).sum::<f32>() / x.iter().map(|v| v * v).sum::<f32>()
}

/// Share of energy below `hz` through four cascaded one-pole low-passes.
pub(crate) fn energy_below(x: &[f32], hz: f32) -> f32 {
    let a = (-std::f32::consts::TAU * hz / SR).exp();
    energy_through(x, |y| {
        let mut state = 0.0f32;
        for v in y.iter_mut() {
            state = *v + a * (state - *v);
            *v = state;
        }
    })
}

/// Share of energy above `hz` through four cascaded one-pole high-passes.
pub(crate) fn energy_above(x: &[f32], hz: f32) -> f32 {
    let a = (-std::f32::consts::TAU * hz / SR).exp();
    energy_through(x, |y| {
        let (mut prev_in, mut prev_out) = (0.0f32, 0.0f32);
        for v in y.iter_mut() {
            let out = a * (prev_out + *v - prev_in);
            prev_in = *v;
            prev_out = out;
            *v = out;
        }
    })
}

pub(crate) fn constructors()
-> std::collections::HashMap<String, modular_runtime::SampleableConstructor> {
    let mut map = std::collections::HashMap::new();
    crate::registry::install_constructors(&mut map);
    map
}

pub(crate) fn deserializers()
-> std::collections::HashMap<String, modular_runtime::ParamsDeserializer> {
    let mut map = std::collections::HashMap::new();
    crate::registry::install_params_deserializers(&mut map);
    map
}

pub(crate) fn layouts() -> std::collections::HashMap<String, modular_runtime::StereoLayout> {
    modular_runtime::stereo_layouts_from_schemas(crate::registry::schemas())
}

pub(crate) struct TestPulse {
    id: String,
    inc: Vec<f64>,
    phase: std::cell::UnsafeCell<Vec<f64>>,
    out: std::cell::UnsafeCell<modular_runtime::BlockPort>,
    processed: std::cell::Cell<usize>,
    block_size: usize,
}

unsafe impl Send for TestPulse {}
unsafe impl Sync for TestPulse {}

impl TestPulse {
    pub(crate) fn new(id: &str, pitches: &[f32], sample_rate: f32, block_size: usize) -> Self {
        let inc = pitches
            .iter()
            .map(|&p| modular_dsp_common::utils::voct_to_hz_f64(p as f64) / sample_rate as f64)
            .collect::<Vec<_>>();
        Self {
            id: id.to_string(),
            phase: std::cell::UnsafeCell::new(vec![0.0; inc.len()]),
            out: std::cell::UnsafeCell::new(modular_runtime::BlockPort::new(block_size, inc.len())),
            inc,
            processed: std::cell::Cell::new(0),
            block_size,
        }
    }
}

impl modular_runtime::types::MessageHandler for TestPulse {}

impl Sampleable for TestPulse {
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
    fn processed_to(&self) -> usize {
        self.processed.get()
    }
    fn ensure_processed(&self) {
        self.ensure_processed_to(self.block_size);
    }
    fn get_value_at(&self, _port: &str, lane: usize, index: usize) -> f32 {
        self.ensure_processed_to(index + 1);
        unsafe { (*self.out.get()).get(index, lane) }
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
        _old: &dyn Sampleable,
        _ids: &dyn modular_runtime::types::PreviousIds,
    ) {
    }
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
}
