//! `$limiter`: Beads' peak limiter, which turns a signal down the moment it
//! would pass the ceiling and lets go slowly.

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::cached::Cached;
use modular_dsp_common::utils::sanitize;
use modular_filters_fx_dsp::beads::primitives::Limiter as PeakLimiter;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::SwapGlide;

/// Lowest ceiling, in volts.
const MIN_CEILING: f32 = 1e-3;
/// Largest input magnitude, in volts, so the level the limiter tracks stays
/// finite.
const MAX_INPUT: f32 = 1e15;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct LimiterParams {
    #[input("signal to limit", type = audio)]
    input: PolySignal,
    #[input(
        "the level the output never rises past",
        type = control,
        default = 5.0,
        range = (0.0, ..),
        control_range = (0.0, 20.0),
    )]
    #[deserr(default)]
    ceiling: Option<PolySignal>,
    #[input(
        "how long it takes to let go after a peak, in seconds; short releases distort, long ones pump",
        type = control,
        default = 1.0,
        range = (0.0, ..),
        control_range = (0.0, 10.0),
    )]
    #[deserr(default)]
    release: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct LimiterOutputs {
    #[output("output", "the limited signal", type = cv, default)]
    sample: PolyOutput,
}

#[derive(Default, Clone, Copy, SeedSide)]
struct LaneState {
    limiter: PeakLimiter,
    ceiling: SwapGlide,
    decay: Cached<f32>,
}

const LIMITER_DOCS: ModuleDocs = ModuleDocs {
    summary: "Peak limiter",
    description: "Turns the signal down the instant it would pass the ceiling, so no peak gets \
                  through, then lets it back up over the release. Each lane is limited on its \
                  own.",
    categories: &[ReferenceCategory::Dynamics],
    sections: &[],
    examples: &[
        DocExample {
            title: "Reverb that pumps",
            code: "pad: $saw('c3:m7').mul(2).reverb(4).limiter(5, 4)",
        },
        DocExample {
            title: "Squashed drums",
            code: "drums: $tr909.kick($`c*4`).limiter(1, 0.05)",
        },
    ],
};

#[module(name = "$limiter", docs = LIMITER_DOCS, args(input, ceiling, release), experimental)]
pub struct Limiter {
    outputs: LimiterOutputs,
    lane_state: Box<[LaneState]>,
    params: LimiterParams,
}

/// The limiter's per-sample release coefficient for `release` seconds.
#[inline]
fn decay(release: f32, sample_rate: f32) -> f32 {
    (1.0 / (release.max(0.0) * sample_rate)).min(1.0)
}

impl Limiter {
    fn update(&mut self, sample_rate: f32) {
        let p = &self.params;
        for lane in 0..self.lane_count() {
            let state = &mut self.lane_state[lane];
            state.ceiling.update(
                p.ceiling.value_or(lane, LimiterParams::CEILING_DEFAULT),
                p.ceiling.glide_mark(lane),
                sample_rate,
            );
            let release = p.release.value_or(lane, LimiterParams::RELEASE_DEFAULT);
            let decay = state.decay.get(release, |r| decay(r, sample_rate));
            state.limiter.set_decay(decay);
            let ceiling = (*state.ceiling).max(MIN_CEILING);
            let x = sanitize(p.input.get_value(lane)).clamp(-MAX_INPUT, MAX_INPUT);
            let level = x.abs() / ceiling;
            let y = x * state.limiter.gain(level);
            self.outputs.sample.set(lane, y);
        }
    }
}

message_handlers!(impl Limiter {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::{OutputStruct, Signal};
    use std::f32::consts::TAU;

    const SR: f32 = 48000.0;

    fn make(ceiling: f32, release: f32) -> Limiter {
        let mut outputs = LimiterOutputs::default();
        outputs.set_all_lanes(1);
        Limiter {
            params: LimiterParams {
                input: PolySignal::mono(Signal::Volts(0.0)),
                ceiling: Some(PolySignal::mono(Signal::Volts(ceiling))),
                release: Some(PolySignal::mono(Signal::Volts(release))),
            },
            outputs,
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
            lane_state: vec![LaneState::default(); 1].into_boxed_slice(),
        }
    }

    fn step(limiter: &mut Limiter, x: f32) -> f32 {
        limiter.params.input = PolySignal::mono(Signal::Volts(x));
        limiter.update(SR);
        limiter.outputs.sample.get(0)
    }

    fn sine(amp: f32, n: usize) -> f32 {
        amp * (TAU * 220.0 * n as f32 / SR).sin()
    }

    #[test]
    fn signals_under_the_ceiling_pass_untouched() {
        let mut limiter = make(5.0, 1.0);
        for n in 0..4800 {
            let x = sine(4.9, n);
            assert_eq!(step(&mut limiter, x), x, "{n}");
        }
    }

    #[test]
    fn no_sample_passes_the_ceiling() {
        for ceiling in [0.5f32, 5.0, 20.0] {
            for release in [0.0f32, 0.01, 1.0] {
                let mut limiter = make(ceiling, release);
                for n in 0..9600 {
                    let y = step(&mut limiter, sine(ceiling * 8.0, n));
                    assert!(
                        y.abs() <= ceiling * (1.0 + 1e-6),
                        "ceiling {ceiling} release {release} {n}: {y}"
                    );
                }
            }
        }
    }

    #[test]
    fn gain_recovers_over_the_release() {
        for release in [0.05f32, 0.5] {
            let mut limiter = make(5.0, release);
            for n in 0..480 {
                step(&mut limiter, sine(20.0, n));
            }
            let quiet = 1.0;
            let soon = step(&mut limiter, quiet);
            assert!(soon < 0.5, "release {release}: {soon}");
            let settle = (release * SR * 12.0) as usize;
            let mut y = 0.0;
            for _ in 0..settle {
                y = step(&mut limiter, quiet);
            }
            assert!((y - quiet).abs() < 1e-3, "release {release}: {y}");
        }
    }

    #[test]
    fn longer_releases_hold_the_gain_down_longer() {
        let held = |release: f32| {
            let mut limiter = make(5.0, release);
            for n in 0..480 {
                step(&mut limiter, sine(20.0, n));
            }
            let mut y = 0.0;
            for _ in 0..4800 {
                y = step(&mut limiter, 1.0);
            }
            y
        };
        assert!(held(0.05) > held(0.5));
        assert!(held(0.5) > held(4.0));
    }

    #[test]
    fn non_finite_input_stays_finite() {
        let mut limiter = make(5.0, 1.0);
        for x in [
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::MAX,
            0.0,
            3.0,
        ] {
            let y = step(&mut limiter, x);
            assert!(y.is_finite() && y.abs() <= 5.0 * (1.0 + 1e-6), "{x}: {y}");
        }
    }
}
