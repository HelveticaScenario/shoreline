use std::collections::HashMap;
use std::sync::Arc;

use super::prep::LEVEL;
use super::*;
use modular_runtime::poly::{LaneSum, PolySignal};
use modular_runtime::types::{OutputStruct, PatchUpdateHandler, SampleBuffer, Signal};

const SAMPLE_RATE: f32 = 48000.0;
const PATH: &str = "ir.wav";
/// The gain of a response that passes every frequency alike.
const FLAT: f32 = LEVEL as f32;

fn wav_data(channels: Vec<Vec<f32>>) -> HashMap<String, Arc<WavData>> {
    let data = WavData::new(SampleBuffer::from_samples(channels, SAMPLE_RATE), None);
    HashMap::from([(PATH.to_string(), Arc::new(data))])
}

fn params(channels: usize) -> ConvolveParams {
    ConvolveParams {
        input: PairSignal::from_mono(PolySignal::mono(Signal::Volts(0.0))),
        ir: Wav::new(PATH.to_string(), channels),
        predelay: None,
        length: None,
        reverse: false,
        prepared: None,
        retired: Retired::default(),
    }
}

/// A module as a patch builds it before the swap: constructed and prepared.
fn build(params: ConvolveParams, wavs: &HashMap<String, Arc<WavData>>) -> Convolve {
    let mut outputs = ConvolveOutputs::default();
    outputs.set_all_lanes(2);
    let mut module = Convolve {
        outputs,
        state: ConvolveState::default(),
        params,
        _lane_count: 1,
        _channels: 2,
        _block_index: Default::default(),
        _connected: Default::default(),
    };
    module.init(SAMPLE_RATE);
    module.prepare_resources_impl(wavs, SAMPLE_RATE);
    module
}

fn volts(v: f32) -> Option<LaneSum> {
    Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(v))))
}

/// A module settled without a predecessor.
fn make(params: ConvolveParams, wavs: &HashMap<String, Arc<WavData>>) -> Convolve {
    let mut module = build(params, wavs);
    module.on_patch_update();
    module
}

fn step(module: &mut Convolve, x: f32) -> [f32; 2] {
    module.params.input = PairSignal::from_mono(PolySignal::mono(Signal::Volts(x)));
    module.update(SAMPLE_RATE);
    [module.outputs.sample.get(0), module.outputs.sample.get(1)]
}

fn impulse_response(module: &mut Convolve, len: usize) -> Vec<[f32; 2]> {
    (0..len)
        .map(|n| step(module, if n == 0 { 1.0 } else { 0.0 }))
        .collect()
}

#[test]
fn unit_impulse_passes_the_input_through() {
    let wavs = wav_data(vec![vec![1.0]]);
    let mut module = make(params(1), &wavs);
    for x in [0.5, -1.0, 2.0] {
        let [l, r] = step(&mut module, x);
        assert!((l - x * FLAT).abs() < 1e-5 && l == r, "{l} {r}");
    }
}

#[test]
fn stereo_file_gives_each_side_its_response() {
    let mut left = vec![0.0; 3000];
    let mut right = vec![0.0; 3000];
    left[10] = 1.0;
    right[2500] = 1.0;
    let mut module = make(params(2), &wav_data(vec![left, right]));
    let ir = impulse_response(&mut module, 3000);
    let peak = |side: usize| {
        (0..ir.len())
            .max_by(|&a, &b| ir[a][side].abs().total_cmp(&ir[b][side].abs()))
            .unwrap()
    };
    assert_eq!(peak(0), 10);
    assert_eq!(peak(1), 2500);
    assert!((ir[10][0] - FLAT).abs() < 1e-4, "{}", ir[10][0]);
}

#[test]
fn predelay_and_reverse_shape_the_response() {
    let wavs = wav_data(vec![vec![0.6, 0.0, 0.8]]);
    let mut p = params(1);
    p.predelay = volts(0.001);
    p.reverse = true;
    let mut module = make(p, &wavs);
    let ir = impulse_response(&mut module, 60);
    let delay = 48;
    assert!(ir[..delay].iter().all(|y| y[0].abs() < 1e-5));
    let first = ir[delay][0];
    assert!(first > 0.0);
    assert!(ir[delay + 1][0].abs() < 1e-4);
    assert!((ir[delay + 2][0] / first - 0.75).abs() < 1e-4);
}

/// Predelay delays the input rather than the response, so it can move
/// while the response plays without rebuilding it.
#[test]
fn predelay_follows_its_input() {
    let mut module = make(params(1), &wav_data(vec![vec![1.0]]));
    module.params.predelay = volts(0.002);
    let ir = impulse_response(&mut module, 200);
    let at = |ir: &[[f32; 2]]| ir.iter().position(|y| y[0] != 0.0);
    assert_eq!(at(&ir), Some(96));
    module.params.predelay = volts(0.003);
    let ir = impulse_response(&mut module, 200);
    assert_eq!(at(&ir), Some(144));
}

#[test]
fn length_cuts_the_response() {
    let wavs = wav_data(vec![vec![0.01; 48000]]);
    let mut p = params(1);
    p.length = Some(0.1);
    let mut module = make(p, &wavs);
    let ir = impulse_response(&mut module, 6000);
    assert!(ir[100][0] > 0.0);
    assert!(ir[4800..].iter().all(|y| y[0].abs() < 1e-6));
}

/// A patch update carries the ringing tail across.
#[test]
fn tail_survives_a_patch_update() {
    let mut taps = vec![0.0; 20000];
    taps[15000] = 1.0;
    let wavs = wav_data(vec![taps]);
    let mut old = make(params(1), &wavs);
    let before: Vec<_> = (0..100)
        .map(|n| step(&mut old, if n == 0 { 1.0 } else { 0.0 }))
        .collect();
    assert!(before.iter().all(|y| y[0] == 0.0));

    let mut new = build(params(1), &wavs);
    std::mem::swap(&mut new.state, &mut old.state);
    new.on_patch_update();
    assert!(new.state.tails.iter().all(Option::is_none));
    let after: Vec<_> = (100..16000).map(|_| step(&mut new, 0.0)[0]).collect();
    assert!((after[15000 - 100] - FLAT).abs() < 1e-4);
}

/// `new` carrying `old`'s state, as a patch update leaves it.
fn update(old: &mut Convolve, mut new: Convolve) -> Convolve {
    std::mem::swap(&mut new.state, &mut old.state);
    new.on_patch_update();
    new
}

fn delayed_impulse(delay: usize) -> Vec<Vec<f32>> {
    let mut taps = vec![0.0; delay + 1];
    taps[delay] = 1.0;
    vec![taps]
}

/// A changed response rings out what the old one was playing while the
/// input goes to the new one.
#[test]
fn a_changed_response_lets_the_old_tail_ring_out() {
    let mut old = make(params(1), &wav_data(delayed_impulse(15000)));
    step(&mut old, 1.0);
    let mut new = update(&mut old, build(params(1), &wav_data(delayed_impulse(10))));
    let out: Vec<_> = (1..15100)
        .map(|n| step(&mut new, if n == 1 { 1.0 } else { 0.0 })[0])
        .collect();
    let at = |n: usize| out[n - 1];
    assert!((at(11) - FLAT).abs() < 1e-4, "new response: {}", at(11));
    assert!((at(15000) - FLAT).abs() < 1e-4, "old tail: {}", at(15000));
    let loud = out.iter().filter(|y| y.abs() > 1e-4).count();
    assert_eq!(loud, 2);
}

/// A tail that has rung out leaves `state` at the next patch update, into
/// the params that are dropped off the audio thread.
#[test]
fn a_silent_tail_is_retired() {
    let wavs = wav_data(delayed_impulse(100));
    let mut first = make(params(1), &wavs);
    let mut second = update(&mut first, build(params(1), &wav_data(vec![vec![1.0]])));
    for _ in 0..200 {
        step(&mut second, 0.0);
    }
    let third = update(&mut second, build(params(1), &wav_data(vec![vec![1.0]])));
    assert!(third.state.tails.iter().all(Option::is_none));
    assert_eq!(third.params.retired.0.iter().flatten().count(), 1);
}

/// A change that reuses the slot a finished tail just left keeps that
/// tail in the params.
#[test]
fn a_change_keeps_a_just_retired_tail() {
    let mut first = make(params(1), &wav_data(delayed_impulse(100)));
    let mut second = update(&mut first, build(params(1), &wav_data(delayed_impulse(10))));
    for _ in 0..200 {
        step(&mut second, 0.0);
    }
    let third = update(
        &mut second,
        build(params(1), &wav_data(delayed_impulse(20))),
    );
    assert_eq!(third.params.retired.0.iter().flatten().count(), 1);
    assert_eq!(third.state.tails.iter().flatten().count(), 1);
}

/// With every slot ringing, another change cuts the tail closest to silence
/// and keeps the rest.
#[test]
fn a_change_with_every_tail_ringing_cuts_the_quietest() {
    let mut module = make(params(1), &wav_data(delayed_impulse(30000)));
    for delay in [20000, 10000, 5000] {
        step(&mut module, 0.0);
        module = update(
            &mut module,
            build(params(1), &wav_data(delayed_impulse(delay))),
        );
    }
    let remaining: Vec<_> = module
        .state
        .tails
        .iter()
        .flatten()
        .map(|t| t.remaining)
        .collect();
    assert_eq!(remaining.len(), 2);
    assert!(remaining.iter().all(|&r| r > 10000), "{remaining:?}");
    assert_eq!(module.params.retired.0.iter().flatten().count(), 1);
}

/// A response with a different layout plays from fresh buffers.
#[test]
fn longer_response_after_a_patch_update_plays() {
    let mut old = make(params(1), &wav_data(vec![vec![1.0]]));
    step(&mut old, 1.0);
    let mut taps = vec![0.0; 10000];
    taps[9000] = 1.0;
    let mut new = build(params(1), &wav_data(vec![taps]));
    std::mem::swap(&mut new.state, &mut old.state);
    new.on_patch_update();
    let ir = impulse_response(&mut new, 9100);
    assert!((ir[9000][0] - FLAT).abs() < 1e-4);
}

/// Only the first 20 seconds of a file are read, and the level is set on
/// them alone: an impulse past them neither plays nor lowers the gain.
#[test]
fn a_long_file_is_read_up_to_its_first_20_seconds() {
    let mut taps = vec![0.0; 30 * SAMPLE_RATE as usize];
    taps[0] = 1.0;
    taps[25 * SAMPLE_RATE as usize] = 1.0;
    let mut module = make(params(1), &wav_data(vec![taps]));
    let [l, _] = step(&mut module, 1.0);
    assert!((l - FLAT).abs() < 1e-4, "{l}");
}

#[test]
fn a_non_finite_sample_reads_as_silence() {
    let wavs = wav_data(vec![vec![1.0, f32::NAN, 0.0, f32::INFINITY]]);
    let mut module = make(params(1), &wavs);
    let ir = impulse_response(&mut module, 4);
    assert!((ir[0][0] - FLAT).abs() < 1e-4, "{:?}", ir);
    assert!(ir[1..].iter().all(|y| y[0] == 0.0), "{:?}", ir);
}

/// Preparing the same file with the same shape again reuses the response;
/// another shape builds its own.
#[test]
fn an_unchanged_response_is_shaped_once() {
    let wavs = wav_data(delayed_impulse(3000));
    let ir = |p: ConvolveParams| build(p, &wavs).params.prepared.unwrap().ir;
    let first = ir(params(1));
    assert!(Arc::ptr_eq(&first, &ir(params(1))));
    let mut shorter = params(1);
    shorter.length = Some(0.01);
    assert!(!Arc::ptr_eq(&first, &ir(shorter)));
}

#[test]
fn missing_file_is_silent() {
    let mut module = make(params(1), &HashMap::new());
    assert_eq!(step(&mut module, 1.0), [0.0, 0.0]);
}

#[test]
fn validation_rejects_out_of_range_params() {
    let deserialize =
        |json: serde_json::Value| deserr::deserialize::<ConvolveParams, _, ModuleParamErrors>(json);
    let ir = serde_json::json!({ "type": "wav_ref", "path": PATH, "channels": 1 });
    let ok =
        deserialize(serde_json::json!({ "input": 0, "ir": ir, "predelay": 0.02, "length": 2 }));
    assert!(ok.is_ok());
    assert!(deserialize(serde_json::json!({ "input": 0, "ir": ir, "length": 0 })).is_err());
    assert!(deserialize(serde_json::json!({ "input": 0, "ir": ir, "length": 25 })).is_err());
}
