use deserr::Deserr;
use schemars::JsonSchema;

use crate::core::mix::MixMode;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PORT_MAX_LANES, PolyOutput, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;

fn default_lanes() -> usize {
    1
}

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
pub struct SetLanesParams {
    #[input(
        "the polyphonic signal to fold down",
        type = audio,
    )]
    pub input: PolySignal,
    #[input("number of output lanes", range = (1, 64))]
    #[serde(default = "default_lanes")]
    #[deserr(default = default_lanes())]
    pub lanes: usize,
    #[input(
        "how lanes landing on the same output combine when folding down",
        default = "sum"
    )]
    #[serde(default)]
    #[deserr(default)]
    mode: MixMode,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SetLanesOutputs {
    #[output(
        "output",
        "the input lanes spread evenly across the output lanes with equal-power panning",
        type = cv,
        default
    )]
    sample: PolyOutput,
}

const SET_LANES_DOCS: ModuleDocs = ModuleDocs {
    summary: "Fold lanes to fewer outputs",
    description: "Folds a polyphonic signal down to a set number of lanes, panning the \
                  voices evenly across them: 1 for a mono sum, 2 for a stereo spread. With more \
                  outputs than inputs it spreads the input to fill every output instead.",
    categories: &[ReferenceCategory::Mixer],
    sections: &[],
    examples: &[DocExample {
        title: "Detuned saws spread across stereo",
        code: r#"
            tone: $setLanes($saw($spread(-0.02, 0.02, 5)), 2).track({
              gain: 4,
            })
        "#,
    }],
};

#[module(
    name = "$setLanes",
    docs = SET_LANES_DOCS,
    lanes_param = "lanes",
    args(input, lanes),
    has_init,
    patch_update
)]
pub struct SetLanes {
    outputs: SetLanesOutputs,
    params: SetLanesParams,
    /// Equal-power pan gains, stored row-major as a flat `in_ch * out_ch`
    /// matrix: `gains[i * out_ch + j]` is the gain from input lane `i` to
    /// output lane `j`. Both counts are fixed for the patch's lifetime, so
    /// the matrix is sized to them in `init` (no fixed `PORT_MAX²` upfront cost)
    /// and rebuilt — never reallocated — in `on_patch_update`, then read
    /// unchanged on the audio thread.
    ///
    /// It lives in `lane_state` (not `state`) so the macro's size-aware
    /// transfer never grows a swapped-in box across a lane-count change: a
    /// fresh `init` always sizes each new instance, and `on_patch_update` only
    /// fills within that length.
    lane_state: Box<[f32]>,
}

message_handlers!(impl SetLanes {});

impl SetLanes {
    /// Size the gain matrix to the patch's input × output lane counts on the
    /// main thread, so `on_patch_update` (audio thread) only fills it. Both
    /// counts are resolved by construction time: `out_ch` from `lanes`,
    /// `in_ch` from the input signal's width.
    fn init(&mut self, _sample_rate: f32) {
        let (in_ch, out_ch) = self.logical_lanes();
        self.lane_state = vec![0.0; in_ch * out_ch].into_boxed_slice();
    }

    /// Input and output lanes as the DSL counts them: a stereo lane is one
    /// lane, its sides folded separately.
    fn logical_lanes(&self) -> (usize, usize) {
        let channels = self.channels();
        (
            (self.params.input.lanes() / channels).min(PORT_MAX_LANES),
            self.lane_count() / channels,
        )
    }

    /// Fill `gains` with the equal-power pan matrix mapping `in_ch` (N) input
    /// lanes onto `out_ch` (M) output lanes. `gains[i][j]` is the gain
    /// from input lane `i` to output lane `j`.
    ///
    /// - `M == 1`: plain mono sum (every input contributes gain 1.0 to lane 0).
    /// - `M <= N` (fold-down): each input sits at normalized position
    ///   `t = i/(N-1)` (`0.5` if `N == 1`), mapped to output index space
    ///   `pos = t*(M-1)` and split between adjacent outputs with equal-power
    ///   gains `sqrt(1-frac)`/`sqrt(frac)`. Inputs that land on the same output
    ///   are combined by `mode` in `update()`.
    /// - `M > N` (fold-up): each *output* lane `j` sits at input-space
    ///   position `s = j*(N-1)/(M-1)` and gathers an equal-power interpolation
    ///   of the adjacent input lanes. This fills every output lane — no
    ///   silent gaps. There are no collisions, so `mode` does not apply.
    fn build_gains(gains: &mut [f32], in_ch: usize, out_ch: usize) {
        // Clear any stale entries from a previous topology.
        gains.fill(0.0);

        if in_ch == 0 || out_ch == 0 {
            return;
        }

        // Mono and fold-down are row-keyed: each input owns one row of the
        // flat `in_ch * out_ch` matrix, so iterate rows via `chunks_mut`.
        if out_ch == 1 {
            for row in gains.chunks_mut(out_ch).take(in_ch) {
                row[0] = 1.0;
            }
            return;
        }

        if out_ch <= in_ch {
            // Fold-down: scatter each input across the output field so every
            // input contributes.
            for (i, row) in gains.chunks_mut(out_ch).enumerate().take(in_ch) {
                let t = if in_ch == 1 {
                    0.5
                } else {
                    i as f32 / (in_ch - 1) as f32
                };
                let pos = t * (out_ch - 1) as f32;
                let lo = pos.floor() as usize;
                let frac = pos - lo as f32;
                row[lo] = (1.0 - frac).sqrt();
                if lo + 1 < out_ch {
                    row[lo + 1] = frac.sqrt();
                }
            }
        } else {
            // Fold-up: gather an equal-power interpolation of adjacent inputs
            // into each output so no output lane is left silent. With a
            // single input (N == 1) every output samples it at unity. This
            // branch writes one output column `j` across two adjacent input
            // rows (`lo`, `lo + 1`), so it indexes the flat matrix directly
            // rather than iterating rows.
            for j in 0..out_ch {
                let s = if in_ch == 1 {
                    0.0
                } else {
                    j as f32 * (in_ch - 1) as f32 / (out_ch - 1) as f32
                };
                let lo = s.floor() as usize;
                let frac = s - lo as f32;
                gains[lo * out_ch + j] = (1.0 - frac).sqrt();
                if lo + 1 < in_ch {
                    gains[(lo + 1) * out_ch + j] = frac.sqrt();
                }
            }
        }
    }

    fn update(&mut self, _sample_rate: f32) {
        let (in_ch, out_ch) = self.logical_lanes();
        // Each side folds on its own: lane `l` side `c` is `l * channels + c`.
        let channels = self.channels();
        for side in 0..channels {
            self.update_side(in_ch, out_ch, channels, side);
        }
    }

    fn update_side(&mut self, in_ch: usize, out_ch: usize, channels: usize, side: usize) {
        // Snapshot input lane values once (stack, no allocation).
        let mut in_vals = [0.0f32; PORT_MAX_LANES];
        for (i, v) in in_vals.iter_mut().enumerate().take(in_ch) {
            *v = self.params.input.get_value(i * channels + side);
        }

        let gains = &self.lane_state;

        // Folding up gathers an equal-power crossfade per output (no inputs
        // collide on one output), so the combine mode is irrelevant — sum the
        // crossfade. Folding down can land several inputs on one output, where
        // `mode` decides how they combine. The mode match is hoisted out of the
        // per-output-lane loop so each branch carries only the accumulator
        // it needs — mirrors mix.rs.
        let mode = if out_ch > in_ch {
            MixMode::Sum
        } else {
            self.params.mode
        };
        match mode {
            MixMode::Sum => {
                for j in 0..out_ch {
                    let mut acc = 0.0f32;
                    for i in 0..in_ch {
                        acc += in_vals[i] * gains[i * out_ch + j];
                    }
                    self.outputs.sample.set(j * channels + side, acc);
                }
            }
            MixMode::Average => {
                for j in 0..out_ch {
                    let mut acc = 0.0f32;
                    let mut count: u32 = 0;
                    for i in 0..in_ch {
                        let g = gains[i * out_ch + j];
                        if g == 0.0 {
                            continue;
                        }
                        acc += in_vals[i] * g;
                        count += 1;
                    }
                    self.outputs.sample.set(
                        j * channels + side,
                        if count > 0 { acc / count as f32 } else { 0.0 },
                    );
                }
            }
            MixMode::Max => {
                for j in 0..out_ch {
                    let mut best_abs = -1.0f32;
                    let mut best_val = 0.0f32;
                    for i in 0..in_ch {
                        let g = gains[i * out_ch + j];
                        if g == 0.0 {
                            continue;
                        }
                        let v = in_vals[i] * g;
                        let av = v.abs();
                        // NaN comparisons are false, so NaN never displaces a
                        // finite best — matches mix.rs's no-panic semantics.
                        if av > best_abs {
                            best_abs = av;
                            best_val = v;
                        }
                    }
                    self.outputs.sample.set(
                        j * channels + side,
                        if best_abs >= 0.0 { best_val } else { 0.0 },
                    );
                }
            }
            MixMode::Min => {
                for j in 0..out_ch {
                    let mut best_abs = f32::INFINITY;
                    let mut best_val = 0.0f32;
                    for i in 0..in_ch {
                        let g = gains[i * out_ch + j];
                        if g == 0.0 {
                            continue;
                        }
                        let v = in_vals[i] * g;
                        if v == 0.0 {
                            continue;
                        }
                        let av = v.abs();
                        if av < best_abs {
                            best_abs = av;
                            best_val = v;
                        }
                    }
                    self.outputs.sample.set(
                        j * channels + side,
                        if best_abs.is_finite() { best_val } else { 0.0 },
                    );
                }
            }
        }
    }
}

impl modular_runtime::types::PatchUpdateHandler for SetLanes {
    /// Build the equal-power gain matrix once per patch-apply. Both lane
    /// counts are fixed for the patch's lifetime, and this runs after the
    /// connect pass (so `input.lanes()` is resolved) and after any
    /// `transfer_state_from`, so the unconditional rebuild overwrites a stale
    /// swapped-in matrix. The matrix was sized in `init`, so this only fills it
    /// — allocation-free, safe on the audio thread.
    fn on_patch_update(&mut self) {
        let (in_ch, out_ch) = self.logical_lanes();
        Self::build_gains(&mut self.lane_state, in_ch, out_ch);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::poly::PolySignal;
    use modular_runtime::types::{OutputStruct, Signal};

    /// Build a SetLanes directly, initializing `_lane_count` and the output
    /// lanes the way the module macro would. `lanes` is clamped to
    /// 1–PORT_MAX_LANES (matching the macro's `lanes_param` codegen).
    fn make_set_lanes(params: SetLanesParams) -> SetLanes {
        let lanes = params.lanes.clamp(1, PORT_MAX_LANES);
        let mut outputs = SetLanesOutputs::default();
        outputs.set_all_lanes(lanes);
        let mut m = SetLanes {
            params,
            outputs,
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
            lane_state: Box::default(),
        };
        // Production constructs → init → connects → on_patch_update → process;
        // mirror that order so the gain matrix is sized (init) and built
        // (on_patch_update) before update() reads it.
        m.init(48000.0);
        modular_runtime::types::PatchUpdateHandler::on_patch_update(&mut m);
        m
    }

    fn approx(a: f32, b: f32) {
        assert!((a - b).abs() < 1e-5, "expected {b}, got {a}");
    }

    const HALF_POWER: f32 = std::f32::consts::FRAC_1_SQRT_2; // sqrt(0.5) ≈ 0.7071

    #[test]
    fn test_three_to_two_equal_power_pan() {
        // 3 input lanes folded to 2: inputs land at -1, 0, +1.
        let mut m = make_set_lanes(SetLanesParams {
            input: PolySignal::poly(&[Signal::Volts(1.0), Signal::Volts(1.0), Signal::Volts(1.0)]),
            lanes: 2,
            mode: MixMode::Sum,
        });
        m.update(48000.0);
        assert_eq!(m.outputs.sample.lanes(), 2);
        // lane0 = 1*1 + 1*0.7071 + 1*0 ; lane1 = 1*0 + 1*0.7071 + 1*1
        approx(m.outputs.sample.get(0), 1.0 + HALF_POWER);
        approx(m.outputs.sample.get(1), HALF_POWER + 1.0);
    }

    #[test]
    fn test_center_input_equal_power() {
        // Only the center input is active: it pans equally to both outputs.
        let mut m = make_set_lanes(SetLanesParams {
            input: PolySignal::poly(&[Signal::Volts(0.0), Signal::Volts(4.0), Signal::Volts(0.0)]),
            lanes: 2,
            mode: MixMode::Sum,
        });
        m.update(48000.0);
        approx(m.outputs.sample.get(0), 4.0 * HALF_POWER);
        approx(m.outputs.sample.get(1), 4.0 * HALF_POWER);
    }

    #[test]
    fn test_mono_fold_down_default_lanes() {
        // lanes defaults to 1 in the DSL; here we exercise a plain mono sum.
        let mut m = make_set_lanes(SetLanesParams {
            input: PolySignal::poly(&[Signal::Volts(1.0), Signal::Volts(2.0), Signal::Volts(3.0)]),
            lanes: 1,
            mode: MixMode::Sum,
        });
        m.update(48000.0);
        assert_eq!(m.outputs.sample.lanes(), 1);
        approx(m.outputs.sample.get(0), 6.0);
    }

    #[test]
    fn test_default_lanes_is_one() {
        // The serde/deserr default genuinely yields 1 (mono), not 0.
        let params: SetLanesParams = deserr::deserialize::<
            SetLanesParams,
            _,
            modular_runtime::param_errors::ModuleParamErrors,
        >(serde_json::json!({ "input": 0.0 }))
        .unwrap();
        assert_eq!(params.lanes, 1);
    }

    #[test]
    fn test_single_input_fills_stereo() {
        // Target (2) > input lanes (1): fold-up. The lone input fills both
        // output lanes at unity (dual mono), leaving neither silent.
        let mut m = make_set_lanes(SetLanesParams {
            input: PolySignal::mono(Signal::Volts(5.0)),
            lanes: 2,
            mode: MixMode::Sum,
        });
        m.update(48000.0);
        assert_eq!(m.outputs.sample.lanes(), 2);
        approx(m.outputs.sample.get(0), 5.0);
        approx(m.outputs.sample.get(1), 5.0);
    }

    #[test]
    fn test_average_mode() {
        // 3→2, average of the contributing (non-zero-gain) inputs per output.
        let mut m = make_set_lanes(SetLanesParams {
            input: PolySignal::poly(&[Signal::Volts(1.0), Signal::Volts(2.0), Signal::Volts(3.0)]),
            lanes: 2,
            mode: MixMode::Average,
        });
        m.update(48000.0);
        // lane0 contributors: in0 (1*1=1), in1 (2*0.7071=1.4142) -> avg
        approx(m.outputs.sample.get(0), (1.0 + 2.0 * HALF_POWER) / 2.0);
        // lane1 contributors: in1 (2*0.7071=1.4142), in2 (3*1=3) -> avg
        approx(m.outputs.sample.get(1), (2.0 * HALF_POWER + 3.0) / 2.0);
    }

    #[test]
    fn test_lane_count_clamped() {
        // Over-large lane counts clamp to PORT_MAX_LANES.
        let mut m = make_set_lanes(SetLanesParams {
            input: PolySignal::poly(&[Signal::Volts(1.0), Signal::Volts(2.0)]),
            lanes: PORT_MAX_LANES + 50,
            mode: MixMode::Sum,
        });
        m.update(48000.0);
        assert_eq!(m.outputs.sample.lanes(), PORT_MAX_LANES);
    }

    #[test]
    fn test_target_larger_than_input_fills_all_lanes() {
        // lanes (4) > input lanes (2): fold-up. Each output lane is an
        // equal-power interpolation of the adjacent inputs; no output is silent.
        let mut m = make_set_lanes(SetLanesParams {
            input: PolySignal::poly(&[Signal::Volts(3.0), Signal::Volts(7.0)]),
            lanes: 4,
            mode: MixMode::Sum,
        });
        m.update(48000.0);
        assert_eq!(m.outputs.sample.lanes(), 4);
        // Output positions in input space: 0, 1/3, 2/3, 1.
        let w_near = (2.0f32 / 3.0).sqrt();
        let w_far = (1.0f32 / 3.0).sqrt();
        approx(m.outputs.sample.get(0), 3.0); // input 0 endpoint
        approx(m.outputs.sample.get(1), 3.0 * w_near + 7.0 * w_far);
        approx(m.outputs.sample.get(2), 3.0 * w_far + 7.0 * w_near);
        approx(m.outputs.sample.get(3), 7.0); // input 1 endpoint
        for lane in 0..4 {
            assert!(
                m.outputs.sample.get(lane).abs() > 0.0,
                "lane {lane} should not be silent"
            );
        }
    }

    #[test]
    fn test_mono_fills_all_lanes() {
        // A single input lane spread to 4 fills every output at unity.
        let mut m = make_set_lanes(SetLanesParams {
            input: PolySignal::mono(Signal::Volts(2.0)),
            lanes: 4,
            mode: MixMode::Sum,
        });
        m.update(48000.0);
        for lane in 0..4 {
            approx(m.outputs.sample.get(lane), 2.0);
        }
    }

    #[test]
    fn test_zero_lanes_clamps_to_mono() {
        // An explicit 0 still becomes 1 lane.
        let mut m = make_set_lanes(SetLanesParams {
            input: PolySignal::poly(&[Signal::Volts(2.0), Signal::Volts(4.0)]),
            lanes: 0,
            mode: MixMode::Sum,
        });
        m.update(48000.0);
        assert_eq!(m.outputs.sample.lanes(), 1);
        approx(m.outputs.sample.get(0), 6.0);
    }
}
