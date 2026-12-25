//! Wavefolding effect module.
//!
//! Adapted from the 4ms Ensemble Oscillator warp mode.
//! Copyright 4ms Company. Used under GPL v3.

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::enosc_tables::{self, aa_fold, fold_amount, lookup_fold};
use modular_dsp_common::utils::fade::{DEFAULT_FADE_IN_SECS, FadeIn};
use modular_dsp_common::utils::voct_to_hz;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::SwapGlide;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct FoldParams {
    #[input(
        "signal to fold",
        type = audio,
        range = (-5.0, 5.0),
    )]
    input: PolySignal,
    #[input(
        "how hard the signal folds: 0 clean, 5 most folds",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    amount: PolySignal,
    #[input(
        "pitch of the incoming signal; patch it to reduce aliasing on high notes",
        type = pitch,
    )]
    #[deserr(default)]
    freq: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct FoldOutputs {
    #[output("output", "folded signal", type = cv, default, range = (-5.0, 5.0))]
    sample: PolyOutput,
}

#[derive(Default, Clone, Copy, SeedSide)]
struct LaneState {
    amount: SwapGlide,
    /// Onset fade-in — suppresses the click when the module is first added
    /// (`amount` snaps to its full value on the first sample, so the output
    /// would otherwise jump from silence).
    fade: FadeIn,
}

/// Module-level state holding the sample-rate-derived constants.
#[derive(Default)]
struct FoldState {
    /// Per-sample increment for the onset fade-in.
    fade_inc: f32,
}

const FOLD_DOCS: ModuleDocs = ModuleDocs {
    summary: "Wavefolder",
    description: "Folds the signal back on itself as it grows, turning a plain sine or triangle \
                  into dense, metallic west-coast tones. Sweep or envelope it for that classic \
                  animated timbre.",
    categories: &[ReferenceCategory::Distortion],
    sections: &[],
    examples: &[
        DocExample {
            title: "Slow fold sweep",
            code: "bass: $sine('c2').fold($sine('0.2hz').range(0, 5))",
        },
        DocExample {
            title: "Folded plucks",
            code: r#"
                const notes = $`c3 g3 eb3 bb2`
                melody: $sine(notes).fold($perc(notes, { decay: 0.4 }), {
                  freq: notes,
                })
            "#,
        },
    ],
};

#[module(name = "$fold", docs = FOLD_DOCS, args(input, amount), has_init)]
pub struct Fold {
    outputs: FoldOutputs,
    state: FoldState,
    lane_state: Box<[LaneState]>,
    params: FoldParams,
}

impl Fold {
    /// Compute the sample-rate-dependent fade increment once at construction.
    /// Invoked by the `#[module]` proc macro on the main thread. Sample-rate-only,
    /// so it stays correct even though `transfer_state_from` swaps the whole
    /// `state` struct on a patch update.
    fn init(&mut self, sample_rate: f32) {
        enosc_tables::prime();
        self.state.fade_inc = FadeIn::increment(DEFAULT_FADE_IN_SECS, sample_rate);
    }

    fn update(&mut self, sample_rate: f32) {
        let num_lanes = self.lane_count();
        let freq_connected = !self.params.freq.is_disconnected();
        let fade_inc = self.state.fade_inc;

        for lane in 0..num_lanes {
            let state = &mut self.lane_state[lane];

            let input = self.params.input.get_value(lane);
            let amount_raw = self.params.amount.get_value(lane);

            state
                .amount
                .update(amount_raw, self.params.amount.glide_mark(lane), sample_rate);
            let amount = *state.amount;

            let amount_norm = fold_amount((amount / 5.0).clamp(0.0, 1.0));

            // Apply anti-aliasing when freq is connected
            let amount_norm = if freq_connected {
                let freq_hz = voct_to_hz(self.params.freq.value_or_zero(lane));
                aa_fold(freq_hz / sample_rate, amount_norm)
            } else {
                amount_norm
            };

            // Normalize input from typical [-5, 5] range to [-1, 1]
            let input_norm = (input / 5.0).clamp(-1.0, 1.0);

            // Apply wavefold
            let folded = lookup_fold(input_norm, amount_norm);

            // Fade in over the first few ms to suppress the onset click when
            // the module is first added.
            let fade = state.fade.advance(fade_inc);

            // Scale back to output range
            self.outputs.sample.set(lane, folded * 5.0 * fade);
        }
    }
}

message_handlers!(impl Fold {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::{Connect, OutputStruct, Signal};

    fn make(input: f32, amount: f32) -> Fold {
        let mut outputs = FoldOutputs::default();
        outputs.set_all_lanes(1);
        let mut fold = Fold {
            params: FoldParams {
                input: PolySignal::mono(Signal::Volts(input)),
                amount: PolySignal::mono(Signal::Volts(amount)),
                freq: None,
            },
            outputs,
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
            state: FoldState::default(),
            lane_state: vec![LaneState::default(); 1].into_boxed_slice(),
        };
        fold.init(48000.0);
        fold
    }

    /// Largest single-sample output jump while `amount` is stepped from 0 to a
    /// low target across the bypass hand-off. A constant input means any jump
    /// is a transition artifact, not signal.
    fn max_step_through_threshold(input: f32, target_amount: f32) -> f32 {
        let mut fold = make(input, 0.0);
        // Settle at amount 0.
        for _ in 0..256 {
            fold.update(48000.0);
        }
        let mut prev = fold.outputs.sample.get(0);
        let mut max_step = 0.0_f32;
        // Step the param through a patch swap, whose glide drives the transition.
        let before = fold.params.amount.clone();
        fold.params.amount = PolySignal::mono(Signal::Volts(target_amount));
        fold.params
            .amount
            .mark_glides(Some(&before), 1, &modular_runtime::types::SameIds);
        for _ in 0..4000 {
            fold.update(48000.0);
            let cur = fold.outputs.sample.get(0);
            max_step = max_step.max((cur - prev).abs());
            prev = cur;
        }
        max_step
    }

    #[test]
    fn no_click_sweeping_through_low_amount() {
        // Stepping `amount` from 0 to a low setting crosses the bypass hand-off
        // without a jump. Worst-case input is full-scale (input_norm = -1).
        for &input in &[-5.0f32, -2.5, 2.5, 5.0] {
            // The hand-off spans params 0.17 to 0.41.
            for &target in &[0.3f32, 0.45, 1.0] {
                let step = max_step_through_threshold(input, target);
                assert!(
                    step < 0.2,
                    "output jumped {step} V (input={input}, target_amount={target}) — \
                     expected a smooth transition"
                );
            }
        }
    }

    #[test]
    fn passthrough_at_zero_amount() {
        // amount = 0 is a clean bypass: output equals the input (once the onset
        // fade-in has completed).
        let mut fold = make(3.3, 0.0);
        for _ in 0..256 {
            fold.update(48000.0);
        }
        assert!((fold.outputs.sample.get(0) - 3.3).abs() < 1e-3);
    }

    #[test]
    fn fades_in_on_fresh_add() {
        // A freshly added module with a non-zero amount must start near silence
        // and ramp up, rather than jumping straight to full level (the onset
        // click). Constant input → a steady settled level to compare against.
        let mut fold = make(3.0, 1.28);
        fold.update(48000.0);
        let first = fold.outputs.sample.get(0).abs();
        for _ in 0..8000 {
            fold.update(48000.0);
        }
        let settled = fold.outputs.sample.get(0).abs();
        assert!(
            settled > 1e-3,
            "settled output should be non-zero, got {settled}"
        );
        assert!(
            first < settled * 0.1,
            "onset should be faded in (first {first} should be well below settled {settled})"
        );
    }

    #[test]
    fn carried_over_lane_does_not_refade() {
        // A lane whose state was carried over by `transfer_state_from`
        // arrives with the fade already complete, so it plays at full level
        // immediately instead of re-fading on a patch edit.
        let mut fold = make(3.0, 1.28);
        fold.lane_state[0].fade.gain = 1.0;
        fold.update(48000.0);
        let first = fold.outputs.sample.get(0).abs();
        for _ in 0..8000 {
            fold.update(48000.0);
        }
        let settled = fold.outputs.sample.get(0).abs();
        assert!(
            settled > 1e-3,
            "settled output should be non-zero, got {settled}"
        );
        assert!(
            (first - settled).abs() < 1e-4,
            "carried-over lane should not re-fade (first {first} vs settled {settled})"
        );
    }
}
