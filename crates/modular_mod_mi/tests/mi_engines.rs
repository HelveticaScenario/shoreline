//! The `$mi.*` modules against Plaits' engines (`engines.f32`, rendered by
//! `scripts/mi-reference/drivers/engines.cc` from each unmodified engine and
//! its output gain): the engine's knobs map onto the module's params, and its
//! `out` and `aux` reach the same level, spectrum and polarity once both have
//! settled. String and modal draw the same grains as Plaits, from the seed
//! the test pins. The drums are struck on a steady pulse as well as droning
//! or, for the hi-hats, hissing; the filtered noise is clocked by its trigger
//! as well as running free.
//! The per-sample fixtures compare waveforms; this pins the knob mappings and
//! output gains.

#[path = "../../modular_mod_drums/tests/drum_common/mod.rs"]
mod drum_common;
use modular_mod_mi as registry;
mod dx7_common;

use dx7_common::plaits_voice;
use modular_runtime::Patch;

use modular_mi_dsp::core::tables::{LPC_BANK_WORDS, LPC_WORD_STARTS};
use modular_runtime::params::DeserializedParams;
use modular_runtime::types::ProcessingMode;
use serde_json::{Value, json};

const SAMPLE_RATE: f32 = 48000.0;
const BLOCK: usize = 64;
/// Plaits tunes its notes to its codec's rate, 47,872.34 Hz, so rendered at
/// 48 kHz its pitches sit this many octaves above the modules'.
fn plaits_tuning() -> f32 {
    (48000.0f32 / 47872.34).log2()
}

/// Samples before the comparison, while controls and spectra settle.
const SETTLE: usize = 4000;

/// One output of a module set up as a Plaits case.
struct Port {
    module: &'static str,
    params: Value,
    port: &'static str,
    /// The lane read: a stereo module's left side is lane 0, its right 1.
    lane: usize,
    /// Samples between strikes, for a module whose `trigger` is patched.
    trigger_period: Option<f32>,
}

/// The module outputs standing in for Plaits' `out` and `aux` in `engine` at
/// these knobs (0–1), at `freq` V/Oct, struck every `trigger_period` samples
/// or with the trigger unpatched.
fn ports(engine: i32, freq: f32, h: f32, t: f32, m: f32, trigger_period: Option<f32>) -> [Port; 2] {
    let port = |module, params: Value, port| {
        let mut params = params;
        params["freq"] = json!(freq);
        Port {
            module,
            params,
            port,
            lane: 0,
            trigger_period,
        }
    };
    match engine {
        0 => {
            // Plaits' `harmonics` sets resonance, which rises either side of
            // its centre, and slope, which crossfades from 4-pole below 0.4
            // to 2-pole above 0.65.
            let resonance = 2.667 * ((h - 0.5).abs() - 0.125).max(0.0);
            let slope = ((h - 0.4) * 4.0).clamp(0.0, 1.0);
            let knobs = json!({ "cutoff": 5.0 * t, "resonance": 5.0 * resonance, "slope": 5.0 * slope, "shape": 5.0 * m });
            [
                port("$mi.vcf", knobs.clone(), "lowpass"),
                port("$mi.vcf", knobs, "highpass"),
            ]
        }
        1 => {
            let knobs = |sync| json!({ "ratio": 5.0 * h, "amount": 5.0 * t, "asymmetry": 5.0 * m, "sync": sync });
            [
                port("$mi.phaseDistortion", knobs(true), "output"),
                port("$mi.phaseDistortion", knobs(false), "output"),
            ]
        }
        2..=4 => {
            // Plaits picks the patch from `harmonics`; the driver centres it on
            // one. The cases scrub (trigger unpatched), where Plaits' second
            // voice never gates and the module's one voice sounds alike.
            let voice = plaits_voice(
                (engine - 2) as usize,
                ((h * 32.64).floor() as usize).min(31),
            );
            let knobs = json!({ "voice": voice, "brightness": 5.0 * t, "envelope": 5.0 * m });
            [
                port("$mi.sixOp", knobs.clone(), "output"),
                port("$mi.sixOp", knobs, "output"),
            ]
        }
        5 => {
            let knobs = json!({ "terrain": 5.0 * h, "radius": 5.0 * t, "offset": 5.0 * m });
            [
                port("$mi.waveTerrain", knobs.clone(), "height"),
                port("$mi.waveTerrain", knobs, "pm"),
            ]
        }
        6 => {
            // Plaits' quantiser picks chord `floor(11.22 h - 0.075)` from
            // `harmonics`, rising from its initial 0; `out` and `aux` are the
            // module's left and right sides.
            let chord = (h * 1.02 * 11.0 - 0.075).floor();
            let knobs = json!({ "chord": chord, "registration": 5.0 * m, "tone": 5.0 * t });
            let mut right = port("$mi.stringMachine", knobs.clone(), "output");
            right.lane = 1;
            [port("$mi.stringMachine", knobs, "output"), right]
        }
        7 => {
            // Plaits' quantisers pick chord `floor(11.22 h - 0.075)` from
            // `harmonics` and pattern `floor(12 t - 0.075)` from `timbre`,
            // rising from their initial 0. Its envelope is off, as the
            // module's is at full `decay` once the first trigger strikes it.
            let chord = (h * 1.02 * 11.0 - 0.075).floor();
            let pattern = (t * 12.0 - 0.075).floor();
            let knobs = json!({ "chord": chord, "inversion": 5.0 * t, "pattern": pattern, "shape": 5.0 * m });
            let mut chord = port("$mi.chiptune", knobs.clone(), "chord");
            // Unclocked, the module's chord stands on `freq`, two octaves
            // above Plaits' voicing of the same note; its bass keeps Plaits'
            // pitch.
            if trigger_period.is_none() {
                chord.params["freq"] = json!(freq - 2.0);
            }
            [chord, port("$mi.chiptune", knobs, "bass")]
        }
        8 => {
            let knobs = json!({ "detune": 5.0 * h, "square": 5.0 * t, "shape": 5.0 * m });
            [
                port("$mi.va", knobs.clone(), "dual"),
                port("$mi.va", knobs, "sync"),
            ]
        }
        9 => {
            let knobs = json!({ "shape": 5.0 * h, "fold": 5.0 * t, "asymmetry": 5.0 * m });
            [
                port("$mi.waveshaper", knobs.clone(), "shaped"),
                port("$mi.waveshaper", knobs, "overtones"),
            ]
        }
        10 => {
            let knobs =
                json!({ "ratio": 5.0 * h, "index": 5.0 * t, "feedback": (2.0 * m - 1.0) * 5.0 });
            [
                port("$mi.twoOp", knobs.clone(), "fm"),
                port("$mi.twoOp", knobs, "subOctave"),
            ]
        }
        11 => [
            port(
                "$mi.formant",
                json!({ "formant": (24.0 + 84.0 * t - 60.0) / 12.0 + plaits_tuning(), "ratio": 5.0 * h, "width": 5.0 * m }),
                "output",
            ),
            port(
                "$mi.zOsc",
                json!({ "cutoff": 5.0 * t, "shape": 5.0 * m, "mode": 5.0 * h }),
                "output",
            ),
        ],
        12 => {
            let knobs = |series| json!({ "bumps": 5.0 * h, "centroid": 5.0 * t, "slope": 5.0 * m, "series": series });
            [
                port("$mi.additive", knobs("integer"), "output"),
                port("$mi.additive", knobs("organ"), "output"),
            ]
        }
        14 => {
            // Plaits' quantiser picks chord `floor(11.22 h - 0.075)` from
            // `harmonics`, rising from its initial 0.
            let chord = (h * 1.02 * 11.0 - 0.075).floor();
            let knobs = json!({ "chord": chord, "inversion": 5.0 * t, "waveform": 5.0 * m });
            // The module's `freq` is the root, two octaves below Plaits' note.
            [
                port("$mi.chords", knobs.clone(), "chord"),
                port("$mi.chords", knobs, "root"),
            ]
            .map(|mut p| {
                p.params["freq"] = json!(freq - 2.0);
                p
            })
        }
        15 if h < 0.4 => {
            // The vowel path, where harmonics sounds one synth alone: the
            // formant filters at 0, SAM at 1/6 and LPC just below 1/3.
            let module = match h {
                h if h < 0.1 => "$mi.formantVowel",
                h if h < 0.25 => "$mi.samVowel",
                _ => "$mi.lpcVowel",
            };
            let knobs = json!({ "vowel": 5.0 * m, "formantShift": 5.0 * t });
            [
                port(module, knobs.clone(), "output"),
                port(module, knobs, "excitation"),
            ]
        }
        15 => {
            // The word banks, scanned by morph with the trigger unpatched, as
            // the word index that scans to the same frame.
            // Plaits' quantiser picks bank `floor(6 v - 0.1) - 1` from
            // `v = (6 h - 2) * 0.275`, rising from its initial 0.
            let bank = (((6.0 * h - 2.0) * 0.275) * 6.0 - 0.1).floor() - 1.0;
            let knobs = json!({ "bank": bank, "word": word_index(bank as usize, m), "formantShift": 5.0 * t });
            [
                port("$mi.speak", knobs.clone(), "output"),
                port("$mi.speak", knobs, "excitation"),
            ]
        }
        16 => {
            let knobs = json!({ "density": 5.0 * t, "spread": 5.0 * h, "grainSize": 5.0 * m });
            [
                port("$mi.swarm", knobs.clone(), "saw"),
                port("$mi.swarm", knobs, "sine"),
            ]
        }
        17 => {
            let knobs = json!({ "rate": 5.0 * t, "mode": 5.0 * h, "resonance": 5.0 * m });
            [
                port("$mi.noise", knobs.clone(), "filtered"),
                port("$mi.noise", knobs, "bands"),
            ]
        }
        18 => {
            let knobs = json!({ "density": 5.0 * t, "spread": 5.0 * h, "resonance": 5.0 * m });
            [
                port("$mi.particles", knobs.clone(), "filtered"),
                port("$mi.particles", knobs, "raw"),
            ]
        }
        19 | 20 => {
            let (module, body) = if engine == 19 {
                ("$mi.string", "strings")
            } else {
                ("$mi.modal", "body")
            };
            let knobs = json!({ "structure": 5.0 * h, "brightness": 5.0 * t, "decay": 5.0 * m });
            [
                port(module, knobs.clone(), body),
                port(module, knobs, "exciter"),
            ]
        }
        21 => {
            // Plaits' harmonics raises attack FM, then self FM, then drive on
            // the analog drum, and the FM envelope then its decay on the
            // synthetic one, whose dirt follows harmonics while it drones.
            let kick = json!({
                "tone": 5.0 * t,
                "decay": 5.0 * m,
                "attackFm": 5.0 * (4.0 * h).min(1.0),
                "selfFm": 5.0 * (4.0 * h - 1.0).clamp(0.0, 1.0),
                "drive": 5.0 * (2.0 * h - 1.0).max(0.0),
            });
            let mut synth = json!({
                "tone": 5.0 * t,
                "decay": 5.0 * m,
                "fmEnvelope": 5.0 * (2.0 * h).min(1.0),
                "fmDecay": 5.0 * (2.0 * h - 1.0).max(0.0),
            });
            if trigger_period.is_none() {
                synth["dirt"] = json!(5.0 * h);
            }
            [
                port("$mi.kick", kick, "output"),
                port("$mi.synthKick", synth, "output"),
            ]
        }
        22 => {
            let knobs = |tone: &str| json!({ tone: 5.0 * t, "decay": 5.0 * m, "snappy": 5.0 * h });
            [
                port("$mi.snare", knobs("tone"), "output"),
                port("$mi.synthSnare", knobs("attackFm"), "output"),
            ]
        }
        23 => {
            let knobs = json!({ "tone": 5.0 * t, "decay": 5.0 * m, "noisiness": 5.0 * h });
            [
                port("$mi.hiHat", knobs.clone(), "square"),
                port("$mi.hiHat", knobs, "ring"),
            ]
        }
        _ => panic!("no module for engine {engine}"),
    }
}

/// The `$mi.speak` word index that scans to Plaits' address `address` in
/// `bank`: word i spans i - 0.5 to i + 0.5 of its frames.
fn word_index(bank: usize, address: f32) -> f32 {
    let words =
        &LPC_WORD_STARTS[usize::from(LPC_BANK_WORDS[bank])..=usize::from(LPC_BANK_WORDS[bank + 1])];
    let first = f32::from(words[0]);
    let position = first + address * (f32::from(words[words.len() - 1]) - first - 1.0001);
    let index = words
        .iter()
        .rposition(|&s| f32::from(s) <= position)
        .unwrap()
        .min(words.len() - 2);
    let (start, end) = (f32::from(words[index]), f32::from(words[index + 1]));
    index as f32 - 0.5 + (position - start) / (end - start)
}

/// `samples` of `port`, in volts. A patched trigger comes from a pulse wave,
/// which rises on its first sample.
fn render(port: &Port, samples: usize) -> Vec<f32> {
    let deserializers = {
        let mut m = std::collections::HashMap::new();
        modular_mod_mi::install_params_deserializers(&mut m);
        m
    };
    let mut patch = Patch::new();
    let mut dut_params = port.params.clone();
    if let Some(period) = port.trigger_period {
        let hz = SAMPLE_RATE / period;
        patch.sampleables.insert(
            "clock".to_string(),
            Box::new(drum_common::TestPulse::new(
                "clock",
                &[(hz / 261.625_57).log2()],
                SAMPLE_RATE,
                BLOCK,
            )),
        );
        dut_params["trigger"] =
            json!({ "type": "cable", "module": "clock", "port": "output", "lane": 0 });
    }
    let cached = deserializers[port.module](dut_params).unwrap();
    patch
        .insert_modules_with(
            [(
                "dut".to_string(),
                port.module.to_string(),
                DeserializedParams {
                    params: cached.params,
                    lane_count: cached.lane_count,
                    f64_inputs: false,
                    channels: 1,
                },
                ProcessingMode::Block,
            )],
            SAMPLE_RATE,
            BLOCK,
            &drum_common::constructors(),
            &drum_common::layouts(),
        )
        .unwrap();
    patch.connect_all();
    let mut out = Vec::with_capacity(samples);
    while out.len() < samples {
        for module in patch.sampleables.values() {
            module.start_block();
        }
        let dut = &patch.sampleables["dut"];
        dut.ensure_processed_to(BLOCK);
        for index in 0..BLOCK {
            out.push(dut.get_value_at(port.port, port.lane, index));
        }
    }
    out.truncate(samples);
    out
}

fn rms(x: &[f32]) -> f32 {
    (x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32).sqrt()
}

/// The rms difference between `actual` and `expected` over the loudest 1024
/// samples of `expected` after `SETTLE`, at the lag within ±48 samples, in
/// eighths of a sample, that aligns them best: oscillators that start their
/// phase differently line up only between samples.
fn aligned_error(actual: &[f32], expected: &[f32]) -> f32 {
    let start = (SETTLE..expected.len() - 1024 - 48)
        .step_by(256)
        .max_by(|&a, &b| rms(&expected[a..a + 1024]).total_cmp(&rms(&expected[b..b + 1024])))
        .unwrap();
    let window = start..start + 1024;
    (-48 * 8..=48 * 8)
        .map(|eighths: i32| {
            let whole = eighths.div_euclid(8);
            let fraction = eighths.rem_euclid(8) as f32 / 8.0;
            let error: f32 = window
                .clone()
                .map(|n| {
                    let i = (n as i32 + whole) as usize;
                    let a = actual[i] + (actual[i + 1] - actual[i]) * fraction;
                    let d = a - expected[n];
                    d * d
                })
                .sum();
            (error / window.len() as f32).sqrt()
        })
        .fold(f32::INFINITY, f32::min)
}

/// In-place radix-2 FFT of `re`/`im` (length a power of two).
fn fft(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let angle = -std::f64::consts::TAU / len as f64;
        for start in (0..n).step_by(len) {
            for k in 0..len / 2 {
                let (wr, wi) = ((angle * k as f64).cos(), (angle * k as f64).sin());
                let (a, b) = (start + k, start + k + len / 2);
                let (xr, xi) = (re[b] * wr - im[b] * wi, re[b] * wi + im[b] * wr);
                re[b] = re[a] - xr;
                im[b] = im[a] - xi;
                re[a] += xr;
                im[a] += xi;
            }
        }
        len <<= 1;
    }
}

/// Level in each octave band from 62.5 Hz to 16 kHz, in dB, from Hann-windowed
/// 4096-sample spectra averaged across the signal after `SETTLE`.
fn bands(x: &[f32]) -> Vec<f32> {
    const N: usize = 4096;
    let mut power = vec![0.0f64; N / 2];
    let mut frames = 0;
    for start in (SETTLE..x.len() - N).step_by(N / 2) {
        frames += 1;
        let mut re: Vec<f64> = x[start..start + N]
            .iter()
            .enumerate()
            .map(|(n, &v)| {
                f64::from(v) * (0.5 - 0.5 * (std::f64::consts::TAU * n as f64 / N as f64).cos())
            })
            .collect();
        let mut im = vec![0.0; N];
        fft(&mut re, &mut im);
        for (k, p) in power.iter_mut().enumerate() {
            *p += re[k] * re[k] + im[k] * im[k];
        }
    }
    let hz_per_bin = f64::from(SAMPLE_RATE) / N as f64;
    (0..9)
        .map(|b| {
            let low = 62.5 * f64::from(1 << b);
            let sum: f64 = power
                .iter()
                .enumerate()
                .filter(|(k, _)| (low..2.0 * low).contains(&(*k as f64 * hz_per_bin)))
                .map(|(_, p)| p)
                .sum();
            (10.0 * (sum / f64::from(frames) + 1e-12).log10()) as f32
        })
        .collect()
}

/// Asserts `actual` has `expected`'s level within `level_db`, and the same
/// level in each octave band within `near_db` where the band is within 10 dB
/// of the loudest and within `far_db` down to 40 dB below it.
fn assert_sounds_alike(
    name: &str,
    actual: &[f32],
    expected: &[f32],
    level_db: f32,
    near_db: f32,
    far_db: f32,
) {
    let level = 20.0 * (rms(&actual[SETTLE..]) / rms(&expected[SETTLE..])).log10();
    assert!(level.abs() < level_db, "{name}: level {level} dB");
    let expected = bands(expected);
    let loudest = expected.iter().fold(f32::MIN, |m, &b| m.max(b));
    for (b, (a, e)) in bands(actual).iter().zip(&expected).enumerate() {
        let tolerance = if e > &(loudest - 10.0) {
            near_db
        } else if e > &(loudest - 40.0) {
            far_db
        } else {
            continue;
        };
        assert!((a - e).abs() < tolerance, "{name}: band {b} {a} vs {e} dB");
    }
}

#[test]
fn matches_plaits_engines() {
    let bytes = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../modular_mi_dsp/tests/fixtures/mi/engines.f32"
    ))
    .expect("engines.f32: run scripts/mi-reference/build.sh, or git lfs pull");
    let floats: Vec<f32> = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect();
    // The seed `engines.cc` starts Plaits' random generator from.
    modular_dsp_common::utils::rng::TEST_SEED_BASE.set(Some(1));
    let mut rest = &floats[..];
    while !rest.is_empty() {
        let [engine, note, h, t, m, trigger_period, samples] = rest[..7] else {
            unreachable!()
        };
        let samples = samples as usize;
        let case = &rest[7..7 + 2 * samples];
        rest = &rest[7 + 2 * samples..];
        let engine = engine as i32;
        let freq = (note - 60.0) / 12.0 + plaits_tuning();
        let trigger_period = (trigger_period > 0.0).then_some(trigger_period);
        for (output, port) in ports(engine, freq, h, t, m, trigger_period)
            .iter()
            .enumerate()
        {
            let expected: Vec<f32> = case.iter().skip(output).step_by(2).copied().collect();
            let actual = render(port, samples);
            let name = format!(
                "engine {engine} note {note} knobs {h}/{t}/{m}: {} {}",
                port.module, port.port
            );
            let inverted: Vec<f32> = actual.iter().map(|v| -v).collect();
            // The word banks' glottal pulses alias around the 8 kHz synthesis
            // clock, so the excitation's top octaves swing about 1 dB with a
            // tenth of a cent of pitch; `speak.f32` pins its waveform.
            let near_db = if port.module == "$mi.speak" && port.port == "excitation" {
                1.5
            } else {
                0.6
            };
            // The engine's two snare drums take turns on one noise generator a
            // block at a time, so with snares the modules match it only to the
            // noise's spread, and polarity only where the shell leads.
            let snares = engine == 22 && h > 0.0;
            // The engine's two hi-hats share its noise generator too.
            let noisy = snares || (engine == 23 && h > 0.0);
            // The filtered noise draws its two clocks' values a sample at a
            // time, where the engine draws each clock's block in turn, so it
            // matches the engine only to the noise's spread, and has no
            // polarity to compare. A slow, synced clock through a narrow band
            // spreads its level about 0.3 dB from one draw to the next.
            // The engine's chord voices take their phases from the sweep its
            // knob smoothing starts with, which the module does not repeat, so
            // their nearly coinciding partials beat in another phase.
            let chords = engine == 14;
            let (level_db, near_db) = if engine == 17 {
                (if trigger_period.is_some() { 1.5 } else { 0.5 }, 2.0)
            } else if noisy || chords {
                (0.5, 1.5)
            } else {
                (0.1, near_db)
            };
            assert_sounds_alike(&name, &actual, &expected, level_db, near_db, 3.0);
            // Particles draw Plaits' values in Plaits' order on its block
            // timing, and the snare drums with no snares mute their noise, so
            // they match the engine sample for sample, to the rounding of a pitch
            // given in volts. The pulse wave striking the snare drums rises
            // a sample ahead of the engine's second strike, so they compare
            // up to it.
            // The 808 hi-hat with no noise matches it too, once its drone's
            // level has ramped up (over a sample, where Plaits ramps over its
            // first block). The ring hat's oscillators ramp their frequency
            // from Plaits' initial one the same way, so they keep a phase
            // offset and match only in sound.
            let square_hat = engine == 23 && h == 0.0 && port.port == "square";
            if engine == 18 || (engine == 22 && !snares) || square_hat {
                let exact = match trigger_period {
                    Some(period) if engine >= 22 => 0..period as usize - 1,
                    None if square_hat => SETTLE..samples,
                    _ => 0..samples,
                };
                let error = actual[exact.clone()]
                    .iter()
                    .zip(&expected[exact])
                    .fold(0.0f32, |m, (a, e)| m.max((a - e).abs()));
                assert!(error < 1e-4, "{name}: max error {error}");
            }
            // The chord's voices keep no single phase offset from the
            // engine's, so no lag lines the two up.
            assert!(
                h >= 0.5 && snares
                    || engine == 17
                    || chords
                    || aligned_error(&actual, &expected) < aligned_error(&inverted, &expected),
                "{name}: inverted"
            );
        }
    }
}
