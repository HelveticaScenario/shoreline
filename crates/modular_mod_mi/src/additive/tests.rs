use super::*;
use crate::core::fixture::{assert_rate_independent, harmonics, max_error, records};
use modular_dsp_common::utils::voct_to_hz;
use modular_runtime::types::Signal;

fn mark() -> GlideMark {
    PolySignal::mono(Signal::Volts(0.0)).glide_mark(0)
}

fn knobs(centroid: f32, slope: f32, bumps: f32) -> [f32; 3] {
    [centroid, slope, bumps]
}

fn render(voice: &mut Voice, f0: f32, k: [f32; 3], series: Series, state: &AdditiveState) -> f32 {
    render_offset(voice, f0, k, 0.0, series, state)
}

fn render_offset(
    voice: &mut Voice,
    f0: f32,
    k: [f32; 3],
    offset: f32,
    series: Series,
    state: &AdditiveState,
) -> f32 {
    voice.control(k, state);
    voice.step(f0, (offset, mark()), series, state)
}

/// `seconds` of a tone at `hz` and fixed knobs.
fn tone(
    sample_rate: f32,
    hz: f32,
    (centroid, slope, bumps): (f32, f32, f32),
    series: Series,
    seconds: f32,
) -> Vec<f32> {
    let state = AdditiveState::new(sample_rate);
    let mut voice = Voice::default();
    (0..(sample_rate * seconds) as usize)
        .map(|_| {
            render(
                &mut voice,
                hz / sample_rate,
                knobs(centroid, slope, bumps),
                series,
                &state,
            )
        })
        .collect()
}

/// Replays `additive.f32` (Plaits' amplitude update and harmonic
/// oscillators, rendered a sample at a time) for both series.
#[test]
fn matches_plaits() {
    let state = AdditiveState::new(48000.0);
    let mut integer = Voice::default();
    let mut organ = Voice::default();
    let mut actual = Vec::new();
    let mut expected = Vec::new();
    for record in records("additive", 4 + 2) {
        let k = || knobs(record[1], record[2], record[3]);
        actual.extend([
            render(&mut integer, record[0], k(), Series::Integer, &state),
            render(&mut organ, record[0], k(), Series::Organ, &state),
        ]);
        expected.extend([record[4], record[5]]);
    }
    let (error, at) = max_error(&actual, &expected);
    assert!(error < 1e-5, "max error {error} at sample {}", at / 2);
}

/// A steady tone has the same harmonics at 44.1 and 96 kHz as at 48 kHz.
#[test]
fn sounds_the_same_at_any_rate() {
    for (pitch, settings) in [(-1.0, (2.5, 2.5, 0.0)), (0.5, (1.0, 1.0, 3.0))] {
        for series in [Series::Integer, Series::Organ] {
            assert_rate_independent(
                |sample_rate| tone(sample_rate, voct_to_hz(pitch), settings, series, 0.5),
                voct_to_hz(pitch),
                0.02,
            );
        }
    }
}

/// After the centroid jumps, the spectrum moves toward it at the same speed
/// at any rate.
#[test]
fn glides_at_the_same_speed_at_any_rate() {
    let hz = voct_to_hz(-1.0);
    let glide = |sample_rate: f32| {
        let state = AdditiveState::new(sample_rate);
        let mut voice = Voice::default();
        let jump = (sample_rate * 0.2) as usize;
        let out: Vec<f32> = (0..(sample_rate * 0.26) as usize)
            .map(|n| {
                let centroid = if n < jump { 0.5 } else { 4.5 };
                render(
                    &mut voice,
                    hz / sample_rate,
                    knobs(centroid, 3.0, 0.0),
                    Series::Integer,
                    &state,
                )
            })
            .collect();
        // The second half of this window, 30–60 ms after the jump.
        harmonics(&out[jump..], hz, sample_rate, 16)
    };
    let reference = glide(48000.0);
    let loudest = reference.iter().fold(0.0f32, |m, &a| m.max(a));
    for sample_rate in [44100.0, 96000.0] {
        for (h, (a, r)) in glide(sample_rate).iter().zip(&reference).enumerate() {
            assert!(
                (a - r).abs() < 0.03 * loudest,
                "{sample_rate} Hz, harmonic {}: {a} vs {r}",
                h + 1
            );
        }
    }
}

/// A pitch running backward plays the same harmonics as forward.
#[test]
fn runs_backward() {
    let sample_rate = 48000.0;
    // A whole number of cycles in the measured window, so no harmonic leaks
    // into another.
    let hz = 200.0;
    for series in [Series::Integer, Series::Organ] {
        let forward = tone(sample_rate, hz, (2.0, 2.0, 2.0), series, 0.5);
        let backward = tone(sample_rate, -hz, (2.0, 2.0, 2.0), series, 0.5);
        let forward = harmonics(&forward, hz, sample_rate, 24);
        let backward = harmonics(&backward, hz, sample_rate, 24);
        for (h, (b, f)) in backward.iter().zip(&forward).enumerate() {
            assert!((b - f).abs() < 1e-3, "harmonic {}: {b} vs {f}", h + 1);
        }
    }
}

/// A NaN or infinite knob holds the sound where it is.
#[test]
fn non_finite_knobs_hold() {
    let state = AdditiveState::new(48000.0);
    let mut held = Voice::default();
    let mut glitched = Voice::default();
    for n in 0..2000 {
        let v = match n {
            1000 => f32::NAN,
            1001 => f32::INFINITY,
            1002 => f32::NEG_INFINITY,
            _ => 1.0,
        };
        let a = render(
            &mut held,
            0.01,
            knobs(1.0, 1.0, 1.0),
            Series::Integer,
            &state,
        );
        let b = render(&mut glitched, 0.01, knobs(v, v, v), Series::Integer, &state);
        assert_eq!(a, b, "sample {n}");
    }
}

/// A NaN or infinite pitch, and every knob setting at any rate, leave the
/// output finite and within Plaits' full scale.
#[test]
fn stays_finite_and_bounded() {
    for sample_rate in [2000.0, 8000.0, 44100.0, 96000.0] {
        let state = AdditiveState::new(sample_rate);
        for series in [Series::Integer, Series::Organ] {
            let mut voice = Voice::default();
            for n in 0..20000 {
                let f0 = match n % 500 {
                    100 => f32::NAN,
                    150 => f32::INFINITY,
                    200 => f32::NEG_INFINITY,
                    _ => (n % 7) as f32 * 0.01 - 0.03,
                };
                let t = n as f32 * 0.003;
                let k = knobs(
                    2.5 + 3.0 * t.sin(),
                    2.5 + 3.0 * (t * 1.3).sin(),
                    2.5 + 3.0 * (t * 0.7).sin(),
                );
                let offset = match n % 13 {
                    0 if n % 600 == 0 => f32::NAN,
                    1 if n % 600 == 1 => f32::NEG_INFINITY,
                    5 => -7.25,
                    _ => (t * 2.3).sin() * 3.0,
                };
                let out = render_offset(&mut voice, f0, k, offset, series, &state);
                assert!(
                    out.is_finite() && out.abs() <= 1.0,
                    "{sample_rate} Hz, sample {n}: {out}"
                );
            }
        }
    }
}

/// The spectrum steps on a timebase in seconds: 0.1 s in, while it is still
/// settling, it is where it is at 48 kHz, including at rates under 4 kHz,
/// where several steps share a sample.
#[test]
fn spectrum_keeps_time_at_any_rate() {
    let amplitudes = |sample_rate: f32| {
        let state = AdditiveState::new(sample_rate);
        let mut voice = Voice::default();
        for _ in 0..(sample_rate * 0.1) as usize {
            render(
                &mut voice,
                0.001,
                knobs(4.0, 3.0, 1.0),
                Series::Integer,
                &state,
            );
        }
        voice.amplitudes
    };
    let reference = amplitudes(48000.0);
    for sample_rate in [2000.0, 8000.0, 96000.0] {
        for (k, (a, r)) in amplitudes(sample_rate).iter().zip(&reference).enumerate() {
            assert!(
                (a - r).abs() < 1e-5,
                "{sample_rate} Hz, slot {k}: {a} vs {r}"
            );
        }
    }
}

/// A phase offset plays the same waveform shifted in time, in either series:
/// at a 100-sample period, a quarter-cycle offset leads by 25 samples.
#[test]
fn phase_offset_shifts_the_waveform_in_time() {
    let state = AdditiveState::new(48000.0);
    for series in [Series::Integer, Series::Organ] {
        for settings in [knobs(2.5, 2.5, 0.0), knobs(4.0, 1.0, 3.0)] {
            let tone = |offset: f32| {
                let mut voice = Voice::default();
                (0..4000)
                    .map(|_| render_offset(&mut voice, 0.01, settings, offset, series, &state))
                    .collect::<Vec<f32>>()
            };
            let ahead = tone(0.25);
            let plain = tone(0.0);
            let (error, at) = max_error(&ahead[1000..3000], &plain[1025..3025]);
            assert!(error < 1e-3, "{series:?}: error {error} at {at}");
        }
    }
}

/// An offset that moves, or jumps, ends where a voice started at it plays,
/// within the rounding its phase gathers on the way.
#[test]
fn moving_phase_offset_lands_on_the_held_one() {
    let state = AdditiveState::new(48000.0);
    let k = knobs(3.0, 2.0, 1.0);
    for series in [Series::Integer, Series::Organ] {
        let mut held = Voice::default();
        let mut glided = Voice::default();
        let mut jumped = Voice::default();
        for n in 0..6000 {
            let glide = (n as f32 / 2000.0).min(1.0) * 0.4;
            let jump = if n < 100 { 0.9 } else { 0.4 };
            let a = render_offset(&mut held, 0.01, k, 0.4, series, &state);
            let b = render_offset(&mut glided, 0.01, k, glide, series, &state);
            let c = render_offset(&mut jumped, 0.01, k, jump, series, &state);
            if n >= 3000 {
                assert!(
                    (a - b).abs() < 1e-2,
                    "{series:?}, glided, sample {n}: {a} vs {b}"
                );
                assert!(
                    (a - c).abs() < 1e-2,
                    "{series:?}, jumped, sample {n}: {a} vs {c}"
                );
            }
        }
    }
}

/// A NaN or infinite phase offset holds the phase where it is, and one from
/// the first sample plays as the default offset.
#[test]
fn non_finite_phase_offset_holds() {
    let state = AdditiveState::new(48000.0);
    let k = knobs(1.0, 1.0, 1.0);
    let mut default = Voice::default();
    let mut from_start = Voice::default();
    for n in 0..50 {
        let a = render_offset(
            &mut default,
            0.01,
            k,
            AdditiveParams::PHASE_OFFSET_DEFAULT,
            Series::Integer,
            &state,
        );
        let b = render_offset(&mut from_start, 0.01, k, f32::NAN, Series::Integer, &state);
        assert_eq!(a, b, "sample {n}");
    }
    let mut held = Voice::default();
    let mut glitched = Voice::default();
    for n in 0..200 {
        let v = match n {
            100 => f32::NAN,
            101 => f32::INFINITY,
            102 => f32::NEG_INFINITY,
            _ => 0.3,
        };
        let a = render_offset(&mut held, 0.01, k, 0.3, Series::Integer, &state);
        let b = render_offset(&mut glitched, 0.01, k, v, Series::Integer, &state);
        assert_eq!(a, b, "sample {n}");
    }
}
