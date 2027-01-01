use deserr::Deserr;
use modular_dsp_common::utils::{cached::Cached, sanitize};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;
use schemars::JsonSchema;

/// The highest level the follower reports, reached by a ±5 V signal at 0 dB.
const FULL_LEVEL: f32 = 5.0;

/// `gain` spans ±24 dB over ±5 V.
const DB_PER_VOLT: f32 = 4.8;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct EnvFollowerParams {
    #[input("the sound whose loudness drives the output", type = audio)]
    input: PolySignal,
    #[input(
        "how fast the output rises when the sound gets louder, in seconds",
        type = control,
        default = 0.005,
        range = (0.0, ..),
        control_range = (0.0, 1.0),
    )]
    #[deserr(default)]
    attack: Option<PolySignal>,
    #[input(
        "how fast the output falls when the sound gets quieter, in seconds; longer is smoother, and very short times follow the waveform itself",
        type = control,
        default = 0.15,
        range = (0.0, ..),
        control_range = (0.0, 5.0),
    )]
    #[deserr(default)]
    release: Option<PolySignal>,
    #[input(
        "sensitivity: -5 V = -24 dB, +5 V = +24 dB; raise it for quiet sounds",
        type = control,
        default = 0.0,
        range = (-5.0, 5.0),
    )]
    #[deserr(default)]
    gain: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct EnvFollowerOutputs {
    #[output("output", "how loud the sound is, 0 V in silence", type = cv, default, range = (0.0, 5.0))]
    sample: PolyOutput,
}

/// Share of the previous value a one-pole keeps each sample, for time constant
/// `secs`; zero or less is instant.
#[inline]
fn keep_coeff(secs: f32, sample_rate: f32) -> f32 {
    if secs > 0.0 {
        (-1.0 / (secs * sample_rate)).exp()
    } else {
        0.0
    }
}

#[inline]
fn gain_from_volts(volts: f32) -> f32 {
    10.0f32.powf(volts.clamp(-5.0, 5.0) * DB_PER_VOLT / 20.0)
}

#[derive(Default, Clone, Copy, SeedSide)]
struct EnvFollowerLaneState {
    /// Catches each peak at once and falls at the release time.
    peak: f32,
    /// Climbs to `peak` at the attack time and falls with it, so the release
    /// time alone sets the fall. Climbing to the held peak rather than the
    /// waveform lets a steady tone read close to its peak level.
    level: f32,
    attack: Cached<f32>,
    release: Cached<f32>,
    gain: Cached<f32>,
}

const ENV_FOLLOWER_DOCS: ModuleDocs = ModuleDocs {
    summary: "Envelope follower",
    description: "Turns the loudness of a sound into a control signal, so one sound can \
                  shape another: a drum loop opening a filter, or a kick ducking a pad. \
                  A steady ±5 V tone reads about 5 V, and anything louder stays there.",
    categories: &[ReferenceCategory::Envelope],
    sections: &[],
    examples: &[
        DocExample {
            title: "Kick opens the filter",
            code: r#"
                kick: $tr808.kick($`x ~ x ~`)
                bass: $saw('c2').lpf(
                  $envFollower(kick, { release: 0.3 }).range('c3', 'c6'),
                  2,
                )
            "#,
        },
        DocExample {
            title: "Pad ducking under the kick",
            code: r#"
                kick: $tr808.kick($`x*4`)
                pad: $saw('c3:m9')
                  .lpf('c5')
                  .amp($envFollower(kick).range(3, 0))
            "#,
        },
    ],
};

#[module(name = "$envFollower", docs = ENV_FOLLOWER_DOCS, args(input), experimental)]
pub struct EnvFollower {
    outputs: EnvFollowerOutputs,
    params: EnvFollowerParams,
    lane_state: Box<[EnvFollowerLaneState]>,
}

impl EnvFollower {
    pub fn update(&mut self, sample_rate: f32) {
        for lane in 0..self.lane_count() {
            let state = &mut self.lane_state[lane];
            let attack = state.attack.get(
                self.params
                    .attack
                    .value_or(lane, EnvFollowerParams::ATTACK_DEFAULT),
                |secs| keep_coeff(secs, sample_rate),
            );
            let release = state.release.get(
                self.params
                    .release
                    .value_or(lane, EnvFollowerParams::RELEASE_DEFAULT),
                |secs| keep_coeff(secs, sample_rate),
            );
            let gain = state.gain.get(
                self.params
                    .gain
                    .value_or(lane, EnvFollowerParams::GAIN_DEFAULT),
                gain_from_volts,
            );

            // Limiting ahead of the detector lets the release start as soon as
            // an overloud sound drops, rather than after its excess decays.
            let heard = sanitize(self.params.input.get_value(lane) * gain)
                .abs()
                .min(FULL_LEVEL);
            state.peak = sanitize(heard.max(heard + (state.peak - heard) * release));
            state.level = if state.peak > state.level {
                sanitize(state.peak + (state.level - state.peak) * attack)
            } else {
                state.peak
            };
            self.outputs
                .sample
                .set(lane, state.level.clamp(0.0, FULL_LEVEL));
        }
    }
}

message_handlers!(impl EnvFollower {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::{OutputStruct, Signal};

    const SR: f32 = 48_000.0;

    fn volts(v: f32) -> Option<PolySignal> {
        Some(PolySignal::mono(Signal::Volts(v)))
    }

    fn make(lanes: usize) -> EnvFollower {
        let mut outputs = EnvFollowerOutputs::default();
        outputs.set_all_lanes(lanes);
        EnvFollower {
            outputs,
            params: EnvFollowerParams {
                input: PolySignal::mono(Signal::Volts(0.0)),
                attack: None,
                release: None,
                gain: None,
            },
            lane_state: vec![EnvFollowerLaneState::default(); lanes].into_boxed_slice(),
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        }
    }

    fn step(module: &mut EnvFollower, input: f32) -> f32 {
        module.params.input = PolySignal::mono(Signal::Volts(input));
        module.update(SR);
        module.outputs.sample.get(0)
    }

    fn hold(module: &mut EnvFollower, input: f32, secs: f32) -> f32 {
        (0..(secs * SR) as usize).fold(0.0, |_, _| step(module, input))
    }

    /// The lowest and highest output over the last half of `secs` of a sine.
    fn sine(module: &mut EnvFollower, freq: f32, amp: f32, secs: f32) -> (f32, f32) {
        let n = (secs * SR) as usize;
        let (mut lo, mut hi) = (f32::MAX, f32::MIN);
        for i in 0..n {
            let phase = (i as f32 * freq / SR).fract() * std::f32::consts::TAU;
            let out = step(module, amp * phase.sin());
            if i > n / 2 {
                lo = lo.min(out);
                hi = hi.max(out);
            }
        }
        (lo, hi)
    }

    #[test]
    fn silence_reads_zero() {
        assert_eq!(hold(&mut make(1), 0.0, 0.1), 0.0);
    }

    #[test]
    fn a_steady_tone_reads_its_peak_level() {
        for amp in [1.0, 2.5, 5.0] {
            for attack in [0.0, 0.005, 0.1] {
                let mut m = make(1);
                m.params.attack = volts(attack);
                let (lo, hi) = sine(&mut m, 440.0, amp, 2.0);
                assert!(
                    lo > amp * 0.98 && hi <= amp * 1.001,
                    "amp {amp}, attack {attack}: {lo}..{hi}"
                );
            }
        }
    }

    #[test]
    fn polarity_is_ignored() {
        let up = hold(&mut make(1), 3.0, 0.01);
        assert_eq!(up, hold(&mut make(1), -3.0, 0.01));
    }

    #[test]
    fn attack_time_governs_the_rise() {
        let mut m = make(1);
        m.params.attack = volts(0.1);
        let out = hold(&mut m, 4.0, 0.1);
        let expected = 4.0 * (1.0 - (-1.0f32).exp());
        assert!((out - expected).abs() < 0.01, "{out} vs {expected}");
    }

    #[test]
    fn release_time_governs_the_fall() {
        let mut m = make(1);
        m.params.attack = volts(0.0);
        m.params.release = volts(0.2);
        assert_eq!(hold(&mut m, 4.0, 0.01), 4.0);
        let out = hold(&mut m, 0.0, 0.2);
        let expected = 4.0 * (-1.0f32).exp();
        assert!((out - expected).abs() < 0.01, "{out} vs {expected}");
    }

    #[test]
    fn a_long_attack_leaves_the_release_time_alone() {
        let mut m = make(1);
        m.params.attack = volts(0.5);
        m.params.release = volts(0.05);
        let settled = hold(&mut m, 4.0, 5.0);
        assert!(settled > 3.99, "{settled}");
        let out = hold(&mut m, 0.0, 0.05);
        let expected = settled * (-1.0f32).exp();
        assert!((out - expected).abs() < 0.01, "{out} vs {expected}");
    }

    #[test]
    fn gain_scales_in_decibels() {
        let mut m = make(1);
        m.params.gain = volts(2.5);
        let out = hold(&mut m, 0.5, 0.5);
        let expected = 0.5 * 10.0f32.powf(12.0 / 20.0);
        assert!((out - expected).abs() < 1e-3, "{out} vs {expected}");
    }

    #[test]
    fn a_loud_sound_stays_at_full_level_and_releases_at_once() {
        let mut m = make(1);
        m.params.attack = volts(0.0);
        assert_eq!(hold(&mut m, 40.0, 0.1), FULL_LEVEL);
        assert!(step(&mut m, 0.0) < FULL_LEVEL);
    }

    #[test]
    fn lanes_are_independent() {
        let mut m = make(2);
        m.params.input = PolySignal::poly(&[Signal::Volts(2.0), Signal::Volts(0.0)]);
        for _ in 0..SR as usize {
            m.update(SR);
        }
        assert!((m.outputs.sample.get(0) - 2.0).abs() < 1e-3);
        assert_eq!(m.outputs.sample.get(1), 0.0);
    }

    #[test]
    fn a_nan_input_recovers() {
        let mut m = make(1);
        hold(&mut m, 2.0, 0.1);
        assert!(step(&mut m, f32::NAN).is_finite());
        let out = hold(&mut m, 2.0, 0.5);
        assert!((out - 2.0).abs() < 1e-3, "{out}");
    }
}
