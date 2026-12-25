use super::super::tests::{SR, poly_volts, rms};
use super::super::wav_load::MIN_LOADED_FRAMES;
use super::*;
use modular_runtime::types::{Connect, LaneExpansion, OutputStruct, SampleBuffer, Signal};

const PATH: &str = "pad.wav";

fn wav_data(channels: Vec<Vec<f32>>, sample_rate: f32) -> HashMap<String, Arc<WavData>> {
    let data = WavData::new(SampleBuffer::from_samples(channels, sample_rate), None);
    HashMap::from([(PATH.to_string(), Arc::new(data))])
}

/// One second of a 220 Hz sine per channel, at `sample_rate`.
fn sine_wav(channels: usize, sample_rate: f32) -> HashMap<String, Arc<WavData>> {
    let n = sample_rate as usize;
    let channel = (0..n)
        .map(|i| (std::f32::consts::TAU * 220.0 * i as f32 / sample_rate).sin() * 0.5)
        .collect::<Vec<_>>();
    wav_data(vec![channel; channels], sample_rate)
}

fn sampler_params(quality: GranularQuality, channels: usize) -> GranularSamplerParams {
    GranularSamplerParams {
        wav: Wav::new(PATH.to_string(), channels),
        trigger: poly_volts(&[0.0]),
        time: poly_volts(&[2.5]),
        size: poly_volts(&[2.0]),
        shape: None,
        freq: None,
        root_freq: None,
        spread: None,
        quality,
        loaded: None,
        mono: false,
    }
}

/// Build a module the way the engine does: `init`, `prepare_resources`,
/// then `on_patch_update`.
fn make(params: GranularSamplerParams, wav: &HashMap<String, Arc<WavData>>) -> GranularSampler {
    let mut m = construct(params, wav);
    m.on_patch_update();
    m
}

/// A module up to the point where state transfer happens.
fn construct(
    params: GranularSamplerParams,
    wav: &HashMap<String, Arc<WavData>>,
) -> GranularSampler {
    construct_from(params, wav, 1)
}

/// As [`construct`], with each cable read from a producer with `producer`
/// channels.
fn construct_from(
    mut params: GranularSamplerParams,
    wav: &HashMap<String, Arc<WavData>>,
    producer: usize,
) -> GranularSampler {
    // One voice per side of each lane, inputs expanded as the patch does.
    let lanes = 2 * sampler_lane_count(&params);
    params.expand_lanes(&LaneExpansion {
        channels: 2,
        producer: &|_, _| producer,
    });
    let mut outputs = GranularSamplerOutputs::default();
    outputs.set_all_lanes(lanes);
    let mut m = GranularSampler {
        outputs,
        state: Default::default(),
        params,
        lane_state: (0..lanes).map(|_| Default::default()).collect(),
        _lane_count: lanes,
        _channels: 2,
        _block_index: Default::default(),
        _connected: Default::default(),
    };
    m.init(SR);
    m.prepare_resources_impl(wav, SR);
    m
}

/// Transfer `old`'s state into `new` as a patch update does.
fn transfer(old: &mut GranularSampler, new: &mut GranularSampler) {
    std::mem::swap(&mut old.state, &mut new.state);
    std::mem::swap(&mut old.lane_state, &mut new.lane_state);
    new.on_patch_update();
}

fn buffer(m: &GranularSampler, voice: usize) -> &GrainBuffer {
    &m.lane_state[voice].voice.granular.buffer
}

/// Trigger every voice once at sample 1000 and return each side of each
/// output lane (`l * 2 + c`) over the following half second.
fn play(m: &mut GranularSampler) -> Vec<Vec<f32>> {
    let voices = m.lane_state.len();
    let mut out = vec![Vec::new(); voices];
    for n in 0..1000 + 24_000 {
        let level = if (1000..1010).contains(&n) { 5.0 } else { 0.0 };
        m.params.trigger = poly_volts(&vec![level; voices]);
        m.update(SR);
        if n >= 1000 {
            for (lane, o) in out.iter_mut().enumerate() {
                o.push(m.outputs.sample.get(lane));
            }
        }
    }
    out
}

#[test]
fn buffer_length_follows_the_file_at_each_quality() {
    let wav = sine_wav(1, 44100.0);
    for (quality, frames) in [
        (GranularQuality::Digital, 48_000),
        (GranularQuality::Vintage, 32_000),
        (GranularQuality::CleanTape, 24_000),
        (GranularQuality::DirtyTape, 24_000),
    ] {
        let m = make(sampler_params(quality, 1), &wav);
        assert_eq!(buffer(&m, 0).max_delay(), frames, "{quality:?}");
        assert_eq!(buffer(&m, 0).duration(), frames, "{quality:?}");
    }
}

#[test]
fn short_files_pad_to_the_shortest_buffer() {
    let short = wav_data(vec![vec![0.5; 10]], SR);
    let m = make(sampler_params(GranularQuality::Digital, 1), &short);
    assert_eq!(buffer(&m, 0).max_delay() as usize, MIN_LOADED_FRAMES);
}

#[test]
fn grains_play_deep_into_a_long_file() {
    // A minute at 48 kHz, silent except for its first second, where grains
    // at `time` 0 begin.
    let n = 60 * SR as usize;
    let mut lane = vec![0.0; n];
    for (i, x) in lane.iter_mut().take(SR as usize).enumerate() {
        *x = (std::f32::consts::TAU * 220.0 * i as f32 / SR).sin() * 0.5;
    }
    let wav = wav_data(vec![lane], SR);
    let mut p = sampler_params(GranularQuality::Digital, 1);
    p.time = poly_volts(&[0.0]);
    let mut m = make(p, &wav);
    assert_eq!(buffer(&m, 0).max_delay() as usize, n);
    let out = play(&mut m);
    assert!(rms(&out[0]) > 0.2, "{}", rms(&out[0]));
}

#[test]
fn voices_on_one_channel_share_its_buffer() {
    let wav = sine_wav(1, SR);
    let mut p = sampler_params(GranularQuality::Digital, 1);
    p.trigger = poly_volts(&[0.0, 0.0, 0.0]);
    let m = make(p, &wav);
    assert_eq!(m.lane_state.len(), 6);
    for voice in 1..6 {
        assert!(buffer(&m, 0).shares_with(buffer(&m, voice)));
    }
}

#[test]
fn triggered_grains_play_the_file_in_every_quality() {
    let wav = sine_wav(1, SR);
    for quality in ALL_QUALITIES {
        let mut m = make(sampler_params(quality, 1), &wav);
        let out = play(&mut m);
        assert!(out[0].iter().all(|x| x.is_finite()), "{quality:?}");
        assert!(rms(&out[0]) > 0.2, "{quality:?}: {}", rms(&out[0]));
    }
}

#[test]
fn hot_file_plays_past_full_scale_in_every_quality() {
    let n = SR as usize;
    let lane: Vec<f32> = (0..n)
        .map(|i| (std::f32::consts::TAU * 220.0 * i as f32 / SR).sin() * 2.5)
        .collect();
    let wav = wav_data(vec![lane], SR);
    for quality in ALL_QUALITIES {
        let mut m = make(sampler_params(quality, 1), &wav);
        let out = play(&mut m);
        assert!(out[0].iter().all(|x| x.is_finite()), "{quality:?}");
        let peak = out[0].iter().fold(0.0f32, |a, &x| a.max(x.abs()));
        // Unclipped grains peak near 18.7 V; a buffer that saturates at full
        // scale holds them under 8 V.
        assert!(peak > 12.0, "{quality:?}: peak {peak}");
    }
}

#[test]
fn untriggered_voices_stay_silent() {
    let wav = sine_wav(1, SR);
    let mut m = make(sampler_params(GranularQuality::Digital, 1), &wav);
    for _ in 0..24_000 {
        m.update(SR);
        assert_eq!(m.outputs.sample.get(0), 0.0);
        assert_eq!(m.outputs.sample.get(1), 0.0);
    }
}

#[test]
fn each_side_plays_its_own_channel_of_a_two_channel_file() {
    let n = SR as usize;
    let wav = wav_data(vec![vec![0.5; n], vec![0.0; n]], SR);
    let mut m = make(sampler_params(GranularQuality::Digital, 2), &wav);
    assert_eq!(m.lane_state.len(), 2);
    let out = play(&mut m);
    assert!(rms(&out[0]) > 0.2, "left {}", rms(&out[0]));
    assert!(rms(&out[1]) < 1e-6, "right {}", rms(&out[1]));
}

#[test]
fn a_new_module_keeps_the_buffer_it_inherits_for_the_same_file() {
    let wav = sine_wav(1, SR);
    let mut old = make(sampler_params(GranularQuality::Digital, 1), &wav);
    // Playing freezes the old voice's buffer; a freshly loaded one is not.
    play(&mut old);
    let mut new = construct(sampler_params(GranularQuality::Digital, 1), &wav);
    transfer(&mut old, &mut new);
    assert!(buffer(&new, 0).frozen());
    // Later patch updates keep it too.
    new.on_patch_update();
    assert!(buffer(&new, 0).frozen());
}

#[test]
fn a_quality_change_loads_the_file_again() {
    let wav = sine_wav(1, 44100.0);
    let mut old = make(sampler_params(GranularQuality::Digital, 1), &wav);
    let mut new = construct(sampler_params(GranularQuality::DirtyTape, 1), &wav);
    transfer(&mut old, &mut new);
    assert_eq!(buffer(&new, 0).max_delay(), 24_000);
    new.on_patch_update();
    assert_eq!(buffer(&new, 0).max_delay(), 24_000);
    let out = play(&mut new);
    assert!(rms(&out[0]) > 0.2, "{}", rms(&out[0]));
}

#[test]
fn a_missing_file_plays_silence() {
    let mut m = make(sampler_params(GranularQuality::Vintage, 1), &HashMap::new());
    let out = play(&mut m);
    assert!(out[0].iter().all(|&x| x == 0.0));
}

const ALL_QUALITIES: [GranularQuality; 4] = [
    GranularQuality::Digital,
    GranularQuality::Vintage,
    GranularQuality::CleanTape,
    GranularQuality::DirtyTape,
];

#[test]
fn negative_sizes_play_grains_reversed() {
    // A rising ramp: forward grains rise, reversed grains fall.
    let n = SR as usize;
    let ramp = (0..n).map(|i| i as f32 / n as f32 * 0.5).collect();
    let wav = wav_data(vec![ramp], SR);
    let slope = |size: f32| {
        let mut p = sampler_params(GranularQuality::Digital, 1);
        p.size = poly_volts(&[size]);
        p.shape = poly_volts(&[0.0]);
        let out = play(&mut make(p, &wav));
        out[0][4000] - out[0][2000]
    };
    assert!(slope(3.0) > 0.01, "forward {}", slope(3.0));
    assert!(slope(-3.0) < -0.01, "reversed {}", slope(-3.0));
}

#[test]
fn a_one_channel_file_plays_each_lane_from_one_voice() {
    let wav = sine_wav(1, SR);
    let mut p = sampler_params(GranularQuality::Digital, 1);
    p.spread = poly_volts(&[0.0]);
    let mut m = make(p, &wav);
    assert!(m.params.mono);
    let out = play(&mut m);
    assert!(rms(&out[0]) > 0.2, "{}", rms(&out[0]));
    for (l, r) in out[0].iter().zip(&out[1]) {
        assert!((l - r).abs() < 1e-6, "{l} {r}");
    }
    let stereo = make(
        sampler_params(GranularQuality::Digital, 2),
        &sine_wav(2, SR),
    );
    assert!(!stereo.params.mono);
}

#[test]
fn widening_carries_the_right_side_on_from_the_left() {
    // Two modules play a one-channel file; one is widened mid-grain, its
    // trigger then read from a stereo producer whose sides `step` feeds
    // alike. It plays on exactly as the one kept mono.
    let wav = sine_wav(1, SR);
    let p = || {
        let mut p = sampler_params(GranularQuality::Digital, 1);
        p.size = poly_volts(&[4.0]);
        p
    };
    let mut kept = make(p(), &wav);
    let mut widened = make(p(), &wav);
    let step = |m: &mut GranularSampler, n: usize| {
        let level = if n % 2400 < 10 { 5.0 } else { 0.0 };
        m.params.trigger = poly_volts(&[level, level]);
        m.update(SR);
        (m.outputs.sample.get(0), m.outputs.sample.get(1))
    };
    for n in 0..5000 {
        assert_eq!(step(&mut kept, n), step(&mut widened, n));
    }
    let mut stereo_params = p();
    stereo_params.trigger = Some(PolySignal::mono(Signal::cable("clk", "output", 0)));
    let mut stereo = construct_from(stereo_params, &wav, 2);
    transfer(&mut widened, &mut stereo);
    assert!(!stereo.params.mono);
    let mut heard = 0.0f32;
    for n in 5000..15_000 {
        let (l1, r1) = step(&mut kept, n);
        let (l2, r2) = step(&mut stereo, n);
        assert!(
            (l1 - l2).abs() < 1e-4 && (r1 - r2).abs() < 1e-4,
            "at {n}: {l1} {r1} vs {l2} {r2}"
        );
        heard = heard.max(r2.abs());
    }
    assert!(heard > 0.05, "silent");
}

#[test]
fn a_file_with_more_than_two_channels_plays_one_on_each_lane() {
    let n = SR as usize;
    let wav = wav_data(vec![vec![0.1; n], vec![0.2; n], vec![0.3; n]], SR);
    let m = make(sampler_params(GranularQuality::Digital, 3), &wav);
    assert_eq!(m.lane_state.len(), 6);
    for lane in 0..3 {
        // Both sides of a lane play its channel.
        assert!(buffer(&m, 2 * lane).shares_with(buffer(&m, 2 * lane + 1)));
    }
    assert!(!buffer(&m, 0).shares_with(buffer(&m, 2)));
    assert!(!buffer(&m, 2).shares_with(buffer(&m, 4)));
}
