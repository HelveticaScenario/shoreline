//! A mixer track's mute/solo gate: it switches its audio on or off at a zero
//! crossing, so a gate that opens or closes on a held sound never clicks.

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::SchmittTrigger;
use modular_runtime::module_docs::ModuleDocs;
use modular_runtime::napi::Result;
use modular_runtime::poly::{PolyOutput, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;

/// Seconds a gate takes to fade when its audio never crosses zero, and the
/// fade that lands a gate shut on a queued update's swap.
const FADE_SECONDS: f32 = 0.01;

/// A sample this close to zero switches the gate as a crossing does: the step
/// it leaves is far below hearing.
const ZERO_VOLTS: f32 = 1e-3;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct TrackGateParams {
    #[input("the track's audio", type = audio, bounds)]
    input: PolySignal,
    #[input("high while the track is audible", type = gate)]
    gate: PolySignal,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct TrackGateOutputs {
    #[output("output", "the audio, while the gate is open", type = cv, bounds = input, default)]
    sample: PolyOutput,
}

/// One audio lane's gain and its last input, for finding crossings.
#[derive(Default, Clone, Copy, SeedSide)]
struct GateLane {
    gain: f32,
    prev: f32,
    initialized: bool,
}

#[derive(Default)]
struct TrackGateState {
    gate: SchmittTrigger,
    /// Samples of the playing patch left before a queued update closes the
    /// gate, counting the next one; negative once that swap is overdue.
    closing_in: Option<i64>,
    fade_samples: u32,
    fade_step: f32,
}

const TRACK_GATE_DOCS: ModuleDocs = ModuleDocs {
    summary: "Track mute gate",
    description: "Mutes and unmutes a mixer track at a zero crossing of its audio, fading \
                  when none comes. Every track plays through one; mute and solo drive it.",
    categories: &[ReferenceCategory::Utility],
    sections: &[],
    examples: &[],
};

#[module(name = "_trackGate", docs = TRACK_GATE_DOCS, args(input, gate), has_init, patch_update)]
pub struct TrackGate {
    outputs: TrackGateOutputs,
    params: TrackGateParams,
    state: TrackGateState,
    lane_state: Box<[GateLane]>,
}

impl TrackGate {
    fn init(&mut self, sample_rate: f32) {
        let fade = ((FADE_SECONDS * sample_rate) as u32).max(1);
        self.state.fade_samples = fade;
        self.state.fade_step = 1.0 / fade as f32;
    }

    fn update(&mut self, _sample_rate: f32) {
        let lanes = self.lane_count();
        let state = &mut self.state;
        let (open, _) = state.gate.process_with_edge(self.params.gate.get_value(0));

        // A queued update that closes the gate fades it to reach zero on the
        // last sample before the swap: over the last fade, or from wherever
        // the gain stands when fewer samples are left. A swap that never
        // comes lets go one fade after it was due.
        let fade = state.fade_samples as i64;
        let countdown = state.closing_in;
        if let Some(left) = countdown {
            state.closing_in = (left > -fade).then_some(left - 1);
        }
        let target = if open && countdown.is_none_or(|left| left > fade) {
            1.0
        } else {
            0.0
        };

        for lane in 0..lanes {
            let x = self.params.input.get_value(lane);
            let gate = &mut self.lane_state[lane];
            if !gate.initialized {
                gate.gain = target;
                gate.prev = x;
                gate.initialized = true;
            }
            let held = gate.gain;
            if held != target {
                let crossed = x.abs() <= ZERO_VOLTS || (x > 0.0) != (gate.prev > 0.0);
                gate.gain = if crossed {
                    target
                } else if target > held {
                    (held + state.fade_step).min(target)
                } else {
                    (held - state.fade_step).max(target)
                };
            }
            if let Some(left) = countdown {
                let after = (left - 1).max(0) as f32;
                if held > after * state.fade_step {
                    gate.gain = gate.gain.min(held * after / left.max(1) as f32);
                }
            }
            gate.prev = x;

            let gain = gate.gain;
            let out = &mut self.outputs.sample;
            out.set(lane, x * gain);
            if out.stores_bounds() {
                out.set_bounds(lane, self.params.input.get_bounds(lane).map(|x| x * gain));
            }
        }
    }

    fn on_close_gate(&mut self, samples: &Option<u32>) -> Result<()> {
        self.state.closing_in = samples.map(i64::from);
        Ok(())
    }
}

impl modular_runtime::types::PatchUpdateHandler for TrackGate {
    /// The swap a closing countdown led up to has happened.
    fn on_patch_update(&mut self) {
        self.state.closing_in = None;
    }
}

message_handlers!(impl TrackGate {
    CloseGate(samples) => TrackGate::on_close_gate,
});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::{OutputStruct, PatchUpdateHandler, Signal};

    const SR: f32 = 1000.0;
    /// `FADE_SECONDS` at `SR`.
    const FADE: usize = 10;

    fn make(open: bool) -> TrackGate {
        let mut outputs = TrackGateOutputs::default();
        outputs.set_all_lanes(1);
        let mut gate = TrackGate {
            params: TrackGateParams {
                input: PolySignal::mono(Signal::Volts(0.0)),
                gate: PolySignal::mono(Signal::Volts(if open { 5.0 } else { 0.0 })),
            },
            outputs,
            state: TrackGateState::default(),
            lane_state: vec![GateLane::default()].into_boxed_slice(),
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        };
        gate.init(SR);
        gate.on_patch_update();
        gate
    }

    fn set_gate(gate: &mut TrackGate, open: bool) {
        gate.params.gate = PolySignal::mono(Signal::Volts(if open { 5.0 } else { 0.0 }));
    }

    /// The output for each input sample in turn.
    fn run(gate: &mut TrackGate, input: impl IntoIterator<Item = f32>) -> Vec<f32> {
        input
            .into_iter()
            .map(|x| {
                gate.params.input = PolySignal::mono(Signal::Volts(x));
                gate.update(SR);
                gate.outputs.sample.get(0)
            })
            .collect()
    }

    #[test]
    fn starts_at_its_gate_without_a_fade() {
        assert_eq!(run(&mut make(true), [1.0, 1.0]), [1.0, 1.0]);
        assert_eq!(run(&mut make(false), [1.0, 1.0]), [0.0, 0.0]);
    }

    #[test]
    fn closes_at_the_first_zero_crossing() {
        let mut gate = make(true);
        run(&mut gate, [1.0]);
        set_gate(&mut gate, false);
        let out = run(&mut gate, [2.0, 1.0, -1.0, 2.0]);
        assert!(
            out[0] > 0.0 && out[0] < 2.0,
            "fades while it waits: {out:?}"
        );
        assert_eq!(out[2..], [0.0, 0.0], "shut from the crossing on");
    }

    #[test]
    fn opens_on_a_sample_at_zero_so_an_attack_keeps_its_onset() {
        let mut gate = make(false);
        run(&mut gate, [3.0]);
        set_gate(&mut gate, true);
        assert_eq!(run(&mut gate, [0.0, 2.0, 4.0]), [0.0, 2.0, 4.0]);
    }

    #[test]
    fn fades_when_the_audio_never_crosses_zero() {
        let mut gate = make(true);
        run(&mut gate, [1.0]);
        set_gate(&mut gate, false);
        let out = run(&mut gate, [1.0; FADE + 2]);
        for pair in out.windows(2) {
            assert!(pair[1] <= pair[0], "falls steadily: {out:?}");
        }
        assert_eq!(out[FADE..], [0.0, 0.0], "shut after one fade");
    }

    #[test]
    fn a_closing_countdown_lands_shut_on_the_last_sample_before_the_swap() {
        let mut gate = make(true);
        let swap_in = 2 * FADE;
        gate.on_close_gate(&Some(swap_in as u32)).unwrap();
        let out = run(&mut gate, [1.0; 2 * FADE]);
        assert_eq!(out[..FADE], [1.0; FADE], "full until the fade starts");
        for pair in out[FADE - 1..].windows(2) {
            assert!(pair[1] < pair[0], "fades steadily: {out:?}");
        }
        assert_eq!(out[swap_in - 1], 0.0, "shut by the swap");
    }

    #[test]
    fn a_closing_countdown_cuts_at_a_crossing_inside_its_fade() {
        let mut gate = make(true);
        run(&mut gate, [2.0]);
        gate.on_close_gate(&Some(FADE as u32)).unwrap();
        let out = run(&mut gate, [2.0, 2.0, -2.0, 2.0]);
        assert!(out[1] > 0.0, "fades until the crossing: {out:?}");
        assert_eq!(out[2..], [0.0, 0.0]);
    }

    #[test]
    fn a_late_countdown_fades_from_where_the_gain_stands() {
        let mut gate = make(true);
        run(&mut gate, [1.0]);
        let swap_in = FADE / 4;
        gate.on_close_gate(&Some(swap_in as u32)).unwrap();
        let out = run(&mut gate, [1.0; FADE / 4]);
        let step = 1.0 / swap_in as f32 + 1e-6;
        assert!(1.0 - out[0] <= step, "no jump into the fade: {out:?}");
        for pair in out.windows(2) {
            assert!(
                pair[0] - pair[1] <= step && pair[1] < pair[0],
                "fades steadily: {out:?}"
            );
        }
        assert_eq!(out[swap_in - 1], 0.0, "shut by the swap");
    }

    #[test]
    fn an_overdue_countdown_lets_the_gate_reopen() {
        let mut gate = make(true);
        run(&mut gate, [1.0]);
        gate.on_close_gate(&Some(1)).unwrap();
        let out = run(&mut gate, [1.0; 4 * FADE]);
        assert_eq!(out[0], 0.0);
        assert_eq!(*out.last().unwrap(), 1.0, "a swap that never came lets go");
    }

    #[test]
    fn a_withdrawn_close_stops_the_countdown() {
        let mut gate = make(true);
        gate.on_close_gate(&Some(FADE as u32)).unwrap();
        run(&mut gate, [1.0; FADE / 2]);
        gate.on_close_gate(&None).unwrap();
        let out = run(&mut gate, [1.0; 2 * FADE]);
        assert_eq!(*out.last().unwrap(), 1.0, "back to full: {out:?}");
        assert!(out.iter().all(|&y| y > 0.0), "never shut: {out:?}");
    }

    #[test]
    fn a_swap_ends_the_countdown() {
        let mut gate = make(true);
        gate.on_close_gate(&Some(FADE as u32)).unwrap();
        gate.on_patch_update();
        assert_eq!(run(&mut gate, [1.0; FADE]), [1.0; FADE]);
    }
}
