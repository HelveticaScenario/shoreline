//! Multi-mode overdrive with pre-emphasis tone shaping and 2× oversampling.
//!
//! Modes:
//!   - `Soft` — tanh saturation
//!   - `Hard` — hard clipping
//!   - `Asym` — asymmetric tube-style saturation (even harmonic content)

use deserr::Deserr;
use schemars::JsonSchema;
use std::f32::consts::PI;

use modular_dsp_common::utils::dc_blocker::{DEFAULT_DC_BLOCK_FC_HZ, DcBlocker};
use modular_dsp_common::utils::halfband::{Halfband2xDown, Halfband2xUp};
use modular_dsp_common::utils::one_pole::OnePole;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::SwapGlide;

/// Saturation algorithm.
#[derive(Clone, Copy, Debug, Default, Deserr, JsonSchema, PartialEq, Eq, Connect)]
#[serde(rename_all = "snake_case")]
#[deserr(rename_all = lowercase)]
pub enum OverdriveMode {
    /// smooth, rounded saturation
    #[default]
    Soft,
    /// hard clipping, buzzy and aggressive
    Hard,
    /// asymmetric tube-style grit, warmer and thicker
    Asym,
}

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
pub struct OverdriveParams {
    #[input(
        "signal to overdrive",
        type = audio,
    )]
    pub input: PolySignal,
    #[input(
        "how hard the signal hits the saturator: 0 unity gain, 5 about +30 dB",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    pub drive: PolySignal,
    #[input(
        "which frequencies distort most: -5 dark, 0 neutral, +5 bright; the overall balance stays flat",
        type = control,
        default = 0.0,
        range = (-5.0, 5.0),
    )]
    #[deserr(default)]
    pub tone: Option<PolySignal>,
    #[input("saturation character", default = "soft")]
    #[serde(default)]
    #[deserr(default)]
    pub mode: Option<OverdriveMode>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OverdriveOutputs {
    #[output("output", "overdriven signal", type = cv, default)]
    sample: PolyOutput,
}

#[derive(Default, Clone, Copy, SeedSide)]
struct LaneState {
    drive: SwapGlide,
    tone: SwapGlide,
    up: Halfband2xUp,
    down: Halfband2xDown,
    tilt_pre: OnePole,
    tilt_post: OnePole,
    /// DC blocker (one-pole high-pass) on the input before upsampling.
    dc_blocker: DcBlocker,
    /// The tone the cached high-band gains were computed for, and
    /// the `(pre, post)` gains.
    tone_gains: Option<(f32, f32, f32)>,
}

impl LaneState {
    /// High-band gains `(pre, post)` for `tone` in [-5, 5], cached while the
    /// tone holds. 3^(tone/5) maps tone=-5 → pre=1/3, post=3;
    /// tone=0 → 1, 1; tone=+5 → pre=3, post=1/3. Linear-signal cascade
    /// (pre · post) = 1 at all settings — true pre-emphasis / de-emphasis
    /// pair, no dead zone.
    #[inline(always)]
    fn high_gains(&mut self, tone: f32) -> (f32, f32) {
        match self.tone_gains {
            Some((cached, pre, post)) if cached == tone => (pre, post),
            _ => {
                let amount = tone * 0.2;
                let (pre, post) = (TONE_RANGE.powf(amount), TONE_RANGE.powf(-amount));
                self.tone_gains = Some((tone, pre, post));
                (pre, post)
            }
        }
    }
}

#[derive(Default)]
struct OverdriveState {
    tilt_coeff: f32,
    dc_block_coeff: f32,
}

/// Tilt-EQ pivot frequency, in Hz.
const TILT_PIVOT_HZ: f32 = 1500.0;

/// Maximum drive multiplier (gain at drive = 5).
const MAX_DRIVE_GAIN: f32 = 32.0;

/// Pre/post tilt-EQ high-band gain at tone = ±5. Maps full ±5 range to a
/// 3:1 boost/cut ratio. Larger values = more aggressive tone shift.
const TONE_RANGE: f32 = 3.0;

const OVERDRIVE_DOCS: ModuleDocs = ModuleDocs {
    summary: "Overdrive and clipping",
    description: "Pushes a signal into saturation, from warm rounding to hard clipping or \
                  tube-style grit. `tone` chooses whether the lows or the highs break up first \
                  without changing the overall brightness.",
    categories: &[ReferenceCategory::Distortion],
    sections: &[],
    examples: &[
        DocExample {
            title: "Driven acid bass",
            code: r#"
                bass: $saw('a1')
                  .lpf($sine('0.25hz').range('a2', 'a5'), 4)
                  .overdrive(3)
            "#,
        },
        DocExample {
            title: "Gritty tube chords",
            code: r#"
                chord: $saw('c3:m7')
                  .overdrive(2, {
                    mode: 'asym',
                    tone: -2,
                  })
                  .track({ gain: 4.5 })
            "#,
        },
    ],
};

#[module(
    name = "$overdrive",
    docs = OVERDRIVE_DOCS,
    args(input, drive),
    has_init
)]
pub struct Overdrive {
    outputs: OverdriveOutputs,
    state: OverdriveState,
    lane_state: Box<[LaneState]>,
    params: OverdriveParams,
}

impl Overdrive {
    /// Compute sample-rate-dependent coefficients once at construction.
    /// Invoked by the `#[module]` proc macro on the main thread.
    fn init(&mut self, sample_rate: f32) {
        // Tilt-EQ runs inside the 2× oversampled inner loop.
        let upper_rate = (sample_rate * 2.0).max(1.0);
        let tilt = 1.0 - (-2.0 * PI * TILT_PIVOT_HZ / upper_rate).exp();
        self.state.tilt_coeff = tilt.clamp(0.0, 1.0);

        // DC blocker runs at the base rate before the upsampler.
        self.state.dc_block_coeff = DcBlocker::coeff(DEFAULT_DC_BLOCK_FC_HZ, sample_rate);

        // Tilt-EQ coefficient is constant for the module's lifetime, so seed
        // every lane's filters once here instead of per sample. `init` runs
        // after the macro sizes `lane_state` to the lane count and before
        // the audio thread carries over runtime state, so a later lane-count
        // grow keeps the freshly seeded surplus lanes.
        for lane in self.lane_state.iter_mut() {
            lane.tilt_pre.set_coeff(self.state.tilt_coeff);
            lane.tilt_post.set_coeff(self.state.tilt_coeff);
        }
    }

    fn update(&mut self, sample_rate: f32) {
        let dc_coeff = self.state.dc_block_coeff;
        let mode = self.params.mode.unwrap_or_default();
        let num_lanes = self.lane_count();

        for lane in 0..num_lanes {
            let state = &mut self.lane_state[lane];

            let input = self.params.input.get_value(lane);
            let drive_raw = self.params.drive.get_value(lane);
            let tone_raw = self.params.tone.value_or(lane, 0.0);

            state
                .drive
                .update(drive_raw, self.params.drive.glide_mark(lane), sample_rate);
            state
                .tone
                .update(tone_raw, self.params.tone.glide_mark(lane), sample_rate);
            let drive = (*state.drive).clamp(0.0, 5.0);
            let tone = (*state.tone).clamp(-5.0, 5.0);

            let g = 1.0 + drive * ((MAX_DRIVE_GAIN - 1.0) / 5.0);
            let (pre_high_gain, post_high_gain) = state.high_gains(tone);

            // DC-block the input at base rate before upsampling.
            let x_norm = input / 5.0;
            let dc_out = state.dc_blocker.process(x_norm, dc_coeff);

            let (e, o) = state.up.process(dc_out);
            let e_shaped = process_one(
                e,
                g,
                pre_high_gain,
                post_high_gain,
                mode,
                &mut state.tilt_pre,
                &mut state.tilt_post,
            );
            let o_shaped = process_one(
                o,
                g,
                pre_high_gain,
                post_high_gain,
                mode,
                &mut state.tilt_pre,
                &mut state.tilt_post,
            );
            let y = state.down.process(e_shaped, o_shaped);
            self.outputs.sample.set(lane, y * 5.0);
        }
    }
}

#[inline]
fn process_one(
    x: f32,
    g: f32,
    pre_high_gain: f32,
    post_high_gain: f32,
    mode: OverdriveMode,
    tilt_pre: &mut OnePole,
    tilt_post: &mut OnePole,
) -> f32 {
    let lp_in = tilt_pre.process(x);
    let hp_in = x - lp_in;
    let pre = lp_in + hp_in * pre_high_gain;

    let driven = pre * g;
    let shaped = match mode {
        OverdriveMode::Soft => driven.tanh(),
        OverdriveMode::Hard => driven.clamp(-1.0, 1.0),
        OverdriveMode::Asym => {
            if driven >= 0.0 {
                driven.tanh()
            } else {
                (driven * 0.7).tanh() * 0.85
            }
        }
    };

    let lp_out = tilt_post.process(shaped);
    let hp_out = shaped - lp_out;
    lp_out + hp_out * post_high_gain
}

message_handlers!(impl Overdrive {});

#[doc(hidden)]
pub fn __bench_make_overdrive(params: OverdriveParams) -> Overdrive {
    use modular_runtime::types::OutputStruct;
    let mut outputs = OverdriveOutputs::default();
    outputs.set_all_lanes(1);
    let mut od = Overdrive {
        params,
        outputs,
        _lane_count: 1,
        _channels: 1,
        _block_index: Default::default(),
        _connected: Default::default(),
        state: OverdriveState::default(),
        lane_state: vec![LaneState::default(); 1].into_boxed_slice(),
    };
    od.init(48000.0);
    od
}

impl Overdrive {
    #[doc(hidden)]
    pub fn __bench_update(&mut self, sample_rate: f32) {
        self.update(sample_rate);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::poly::PolySignal;
    use modular_runtime::types::{OutputStruct, Signal};

    fn make(params: OverdriveParams) -> Overdrive {
        let mut outputs = OverdriveOutputs::default();
        outputs.set_all_lanes(1);
        let mut od = Overdrive {
            params,
            outputs,
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
            state: OverdriveState::default(),
            lane_state: vec![LaneState::default(); 1].into_boxed_slice(),
        };
        od.init(48000.0);
        od
    }

    fn default_params(input: f32, drive: f32, mode: OverdriveMode) -> OverdriveParams {
        OverdriveParams {
            input: PolySignal::mono(Signal::Volts(input)),
            drive: PolySignal::mono(Signal::Volts(drive)),
            tone: None,
            mode: Some(mode),
        }
    }

    #[test]
    fn output_is_finite() {
        let mut od = make(default_params(2.0, 3.0, OverdriveMode::Soft));
        for _ in 0..200 {
            od.update(48000.0);
            let y = od.outputs.sample.get(0);
            assert!(y.is_finite(), "output should be finite, got {y}");
        }
    }

    #[test]
    fn output_bounded_for_soft_clip() {
        let mut od = make(default_params(100.0, 5.0, OverdriveMode::Soft));
        // Warm up past the halfband transient on a hard step input.
        for _ in 0..2000 {
            od.update(48000.0);
        }
        for _ in 0..1000 {
            od.update(48000.0);
            let y = od.outputs.sample.get(0);
            assert!(
                y.abs() <= 5.05,
                "soft-clip output should be bounded, got {y}"
            );
        }
    }

    #[test]
    fn output_bounded_for_hard_clip() {
        let mut od = make(default_params(100.0, 5.0, OverdriveMode::Hard));
        for _ in 0..2000 {
            od.update(48000.0);
        }
        for _ in 0..1000 {
            od.update(48000.0);
            let y = od.outputs.sample.get(0);
            assert!(
                y.abs() <= 5.05,
                "hard-clip output should be bounded, got {y}"
            );
        }
    }

    #[test]
    fn dc_input_blocked_to_silence() {
        // 1 V DC into the saturator should be removed by the DC blocker; output
        // converges to ~0 regardless of drive.
        let mut od = make(default_params(1.0, 0.0, OverdriveMode::Soft));
        let mut last = 0.0;
        for _ in 0..4000 {
            od.update(48000.0);
            last = od.outputs.sample.get(0);
        }
        assert!(
            last.abs() < 0.05,
            "expected near 0 V after DC blocker, got {last}"
        );
    }

    /// The highest and lowest output for a 1 V, 480 Hz sine at drive 1,
    /// once the filters settle.
    fn sine_peaks(mode: OverdriveMode) -> (f32, f32) {
        let mut od = make(default_params(0.0, 1.0, mode));
        let (mut max, mut min) = (f32::NEG_INFINITY, f32::INFINITY);
        for n in 0..6000 {
            let x = (2.0 * PI * 0.01 * n as f32).sin();
            od.params.input = PolySignal::mono(Signal::Volts(x));
            od.update(48000.0);
            if n >= 2000 {
                let y = od.outputs.sample.get(0);
                max = max.max(y);
                min = min.min(y);
            }
        }
        (max, min)
    }

    #[test]
    fn each_mode_shapes_the_peaks_its_own_way() {
        // At drive 1 a 1 V sine reaches 1.44 at the saturator: tanh rounds it
        // to 0.89, a hard clip flattens it at 1, and asym squashes the
        // negative half to 0.85 tanh(0.7 x) = 0.65.
        let soft = sine_peaks(OverdriveMode::Soft);
        let hard = sine_peaks(OverdriveMode::Hard);
        let asym = sine_peaks(OverdriveMode::Asym);
        let near = |v: f32, want: f32| (v - want).abs() < 0.1;
        assert!(near(soft.0, 4.47) && near(-soft.1, 4.47), "soft {soft:?}");
        assert!(near(hard.0, 5.0) && near(-hard.1, 5.0), "hard {hard:?}");
        assert!(near(asym.0, 4.47) && near(-asym.1, 3.26), "asym {asym:?}");
    }

    #[test]
    fn high_drive_increases_ac_output_magnitude() {
        // Same AC input through different drives — higher drive should yield
        // a larger peak, even with the DC blocker in place.
        let mut low = make(default_params(0.0, 0.0, OverdriveMode::Soft));
        let mut high = make(default_params(0.0, 5.0, OverdriveMode::Soft));
        let f_norm = 0.01_f32; // ~480 Hz @ 48 kHz — well above DC corner.
        let mut low_peak = 0.0_f32;
        let mut high_peak = 0.0_f32;
        for n in 0..4000 {
            let x = (2.0 * PI * f_norm * n as f32).sin();
            low.params.input = PolySignal::mono(Signal::Volts(x));
            high.params.input = PolySignal::mono(Signal::Volts(x));
            low.update(48000.0);
            high.update(48000.0);
            if n >= 1000 {
                low_peak = low_peak.max(low.outputs.sample.get(0).abs());
                high_peak = high_peak.max(high.outputs.sample.get(0).abs());
            }
        }
        assert!(
            high_peak > low_peak,
            "high drive should produce larger peak, got low={low_peak}, high={high_peak}"
        );
    }
}
