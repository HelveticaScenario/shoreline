use std::ops::Range;

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::{
    GATE_HIGH_VOLTAGE, GATE_LOW_VOLTAGE, SchmittState, SchmittTrigger,
};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{LaneSum, PORT_MAX_LANES, PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;

/// The most octaves `index` climbs, and falls below 0, before looping.
const MAX_OCTAVES: f32 = 10.0;

/// Fills `notes` with the notes of `input` whose `gate` lane is high (every
/// lane without one), lowest first when `sort` is set and otherwise in lane
/// order, and returns how many. `gate_triggers` holds one trigger per input
/// lane.
fn held_notes(
    input: &PolySignal,
    sort: bool,
    gate: Option<&PolySignal>,
    gate_triggers: &mut [SchmittTrigger; PORT_MAX_LANES],
    notes: &mut [f32; PORT_MAX_LANES],
) -> usize {
    let lanes = input.lanes().clamp(1, PORT_MAX_LANES);
    let mut count = 0;
    for (lane, trigger) in gate_triggers.iter_mut().enumerate().take(lanes) {
        if let Some(gate) = gate {
            trigger.process(gate.get_value(lane));
            if trigger.state() != SchmittState::High {
                continue;
            }
        }
        let note = input.get_value(lane);
        let mut at = count;
        while sort && at > 0 && notes[at - 1].total_cmp(&note).is_gt() {
            notes[at] = notes[at - 1];
            at -= 1;
        }
        notes[at] = note;
        count += 1;
    }
    count
}

/// The note a whole `index` picks from `notes` repeated an octave higher past
/// the last and lower below 0. Indices from 0 up and from -1 down each loop
/// after `octaves` octaves.
fn picked(notes: &[f32], index: f32, octaves: f32) -> f32 {
    let span = notes.len() as f32 * octaves;
    let index = if index >= 0.0 {
        index.rem_euclid(span)
    } else {
        -1.0 - (-1.0 - index).rem_euclid(span)
    } as i64;
    let count = notes.len() as i64;
    notes[index.rem_euclid(count) as usize] + index.div_euclid(count) as f32
}

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct ArpParams {
    #[input("the notes to pick from, one per lane, in any order", type = pitch)]
    input: PolySignal,
    #[input(
        "which note to play, rounded down: 0 is the first, each step up the next; past the top the notes repeat an octave higher, below 0 an octave lower. Each lane picks a note of its own",
        type = control,
        control_range = (0.0, 8.0),
    )]
    index: PolySignal,
    #[input(
        "how many octaves `index` climbs, and falls below 0, before looping back, rounded down",
        type = control,
        default = 10.0,
        range = (1, 10),
    )]
    #[deserr(default)]
    octaves: Option<PolySignal>,
    #[input(
        "turns notes on and off: input lane N can be picked only while gate lane N is high. Unset, it takes the `_gate` of the module playing `input`, such as `$midiCV`; `undefined` leaves it unpatched",
        type = gate,
        gate_from = input,
    )]
    #[deserr(default)]
    gate: Option<PolySignal>,
    #[input(
        "samples and holds every other input together: each rising edge reads them all, and the picked notes hold until the next. A lane picks its first note at once, but its gate stays low until a trigger",
        type = trig,
    )]
    #[deserr(default)]
    trigger: Option<LaneSum>,
    #[input(
        "count `index` up from the lowest note; off, it counts through the notes in lane order",
        default = true
    )]
    #[serde(default = "modular_dsp_common::utils::default_true")]
    #[deserr(default = modular_dsp_common::utils::default_true())]
    sort: bool,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ArpOutputs {
    #[output("output", "the picked note", type = pitch, default)]
    output: PolyOutput,
    #[output("gate", "high while any note is held", type = gate)]
    gate: PolyOutput,
}

/// One lane per `index` lane.
fn arp_derive_lane_count(params: &ArpParams) -> usize {
    params.index.lanes().clamp(1, PORT_MAX_LANES)
}

const ARP_DOCS: ModuleDocs = ModuleDocs {
    summary: "Arpeggiator picking chord notes by index",
    description: "Plays the note of a chord that `index` points at, counting up from the \
                  lowest, so any sequence or modulator can play the chord in its own order. \
                  Notes from a module with a `_gate`, such as `$midiCV` or a pattern, \
                  play only while held; with every note released the pitch holds and \
                  `gate` goes low.",
    categories: &[ReferenceCategory::Sequencer],
    sections: &[],
    examples: &[
        DocExample {
            title: "A ramp climbing a chord over two octaves",
            code: r#"
                const notes = $arp('c3:M7', $saw('0.5hz').range(0, 8))
                lead: $saw(notes).lpf('c5', 2)
            "#,
        },
        DocExample {
            title: "Your own order over the keys you hold",
            code: r#"
                const midi = $midiCV({ lanes: 4 })
                const order = $step([0, 2, 1, 4], $clock._beatTrigger)
                const arp = $arp(midi, order)
                keys: $pulse(arp)
                  .amp($perc($clock._beatTrigger, { decay: 0.3 }))
                  .amp(arp._gate)
            "#,
        },
    ],
};

#[module(name = "$arp", stereo = mono, docs = ARP_DOCS, lanes_derive = arp_derive_lane_count, args(input, index), experimental)]
pub struct Arp {
    outputs: ArpOutputs,
    params: ArpParams,
    state: ArpState,
}

struct ArpState {
    /// One per input lane, reading the matching gate lane.
    gate_triggers: [SchmittTrigger; PORT_MAX_LANES],
    /// Each lane's last picked note, which holds while nothing is held or
    /// `index` is not finite.
    pitches: [f32; PORT_MAX_LANES],
    /// Reads `trigger`.
    trigger: SchmittTrigger,
    /// How many lanes the last sample played. A lane past them picks its
    /// first note at once, but its gate stays low until a trigger reads it.
    picked_lanes: usize,
    /// Each lane's `gate` output, which holds between triggers.
    gates: [f32; PORT_MAX_LANES],
}

impl Default for ArpState {
    fn default() -> Self {
        Self {
            gate_triggers: [SchmittTrigger::default(); PORT_MAX_LANES],
            pitches: [0.0; PORT_MAX_LANES],
            trigger: SchmittTrigger::default(),
            picked_lanes: 0,
            gates: [GATE_LOW_VOLTAGE; PORT_MAX_LANES],
        }
    }
}

message_handlers!(impl Arp {});

impl Arp {
    fn update(&mut self, _sample_rate: f32) {
        let edge = match &self.params.trigger {
            Some(trigger) => self.state.trigger.process(trigger.get_value()),
            None => true,
        };
        let lanes = self.lane_count();
        if edge {
            self.pick(0..lanes, true);
        } else if lanes > self.state.picked_lanes {
            self.pick(self.state.picked_lanes..lanes, false);
        }
        self.state.picked_lanes = lanes;
        for lane in 0..lanes {
            self.outputs.output.set(lane, self.state.pitches[lane]);
            self.outputs.gate.set(lane, self.state.gates[lane]);
        }
    }

    /// Picks the note of each lane in `lanes` from the inputs as they are now.
    /// With `edge`, their gates follow whether any note is held; without, they
    /// go low.
    fn pick(&mut self, lanes: Range<usize>, edge: bool) {
        let mut notes = [0.0; PORT_MAX_LANES];
        let held = held_notes(
            &self.params.input,
            self.params.sort,
            self.params.gate.as_ref(),
            &mut self.state.gate_triggers,
            &mut notes,
        );
        let notes = &notes[..held];
        let gate = if edge && held > 0 {
            GATE_HIGH_VOLTAGE
        } else {
            GATE_LOW_VOLTAGE
        };

        for lane in lanes {
            self.state.gates[lane] = gate;
            let index = self.params.index.get_value(lane);
            if held > 0 && index.is_finite() {
                let octaves = self
                    .params
                    .octaves
                    .value_or(lane, ArpParams::OCTAVES_DEFAULT);
                let octaves = if octaves.is_finite() {
                    octaves.floor().clamp(1.0, MAX_OCTAVES)
                } else {
                    MAX_OCTAVES
                };
                self.state.pitches[lane] = picked(notes, index.floor(), octaves);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::{OutputStruct, Signal};

    const SR: f32 = 48000.0;
    const C: f32 = 0.0;
    const E: f32 = 4.0 / 12.0;
    const G: f32 = 7.0 / 12.0;

    fn poly(values: &[f32]) -> PolySignal {
        let signals: Vec<Signal> = values.iter().map(|&v| Signal::Volts(v)).collect();
        PolySignal::poly(&signals)
    }

    /// Picks from C, E and G, given out of order.
    fn make_arp(index: &[f32]) -> Arp {
        let params = ArpParams {
            input: poly(&[G, C, E]),
            index: poly(index),
            octaves: None,
            gate: None,
            trigger: None,
            sort: true,
        };
        let lanes = arp_derive_lane_count(&params);
        let mut outputs = ArpOutputs::default();
        outputs.set_all_lanes(lanes);
        Arp {
            params,
            outputs,
            state: ArpState::default(),
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        }
    }

    fn pick(arp: &mut Arp, index: f32) -> f32 {
        arp.params.index = poly(&[index]);
        arp.update(SR);
        arp.outputs.output.get(0)
    }

    #[test]
    fn index_counts_up_from_the_lowest_note() {
        let mut arp = make_arp(&[0.0]);
        let picks: Vec<f32> = [0.0, 1.0, 2.0, 1.5, 2.99]
            .iter()
            .map(|&i| pick(&mut arp, i))
            .collect();
        assert_eq!(picks, vec![C, E, G, E, G]);
    }

    #[test]
    fn indices_past_either_end_change_octave() {
        let mut arp = make_arp(&[0.0]);
        assert_eq!(pick(&mut arp, 3.0), C + 1.0);
        assert_eq!(pick(&mut arp, 7.0), E + 2.0);
        assert_eq!(pick(&mut arp, -1.0), G - 1.0);
        assert_eq!(pick(&mut arp, -0.5), G - 1.0);
        assert_eq!(pick(&mut arp, -3.0), C - 1.0);
    }

    #[test]
    fn each_index_lane_picks_its_own_note() {
        let mut arp = make_arp(&[0.0, 2.0, 4.0]);
        arp.update(SR);
        let out: Vec<f32> = (0..3).map(|l| arp.outputs.output.get(l)).collect();
        assert_eq!(out, vec![C, G, E + 1.0]);
    }

    #[test]
    fn gate_picks_only_from_held_notes_and_holds_when_released() {
        let mut arp = make_arp(&[0.0]);
        // Lanes hold G, C and E.
        arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
        assert_eq!(pick(&mut arp, 0.0), E);
        assert_eq!(pick(&mut arp, 1.0), G);
        assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);

        arp.params.gate = Some(poly(&[0.0, 0.0, 0.0]));
        assert_eq!(pick(&mut arp, 0.0), G);
        assert_eq!(arp.outputs.gate.get(0), GATE_LOW_VOLTAGE);
    }

    #[test]
    fn non_finite_index_holds_the_pitch() {
        let mut arp = make_arp(&[0.0]);
        assert_eq!(pick(&mut arp, 1.0), E);
        assert_eq!(pick(&mut arp, f32::NAN), E);
        assert_eq!(pick(&mut arp, f32::INFINITY), E);
    }

    fn set_trigger(arp: &mut Arp, v: f32) {
        arp.params.trigger = Some(LaneSum::from_poly(poly(&[v])));
    }

    #[test]
    fn trigger_holds_every_input_between_edges() {
        let mut arp = make_arp(&[0.0]);
        set_trigger(&mut arp, 0.0);
        arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
        assert_eq!(pick(&mut arp, 1.0), E, "the first sample picks a note");
        assert_eq!(
            arp.outputs.gate.get(0),
            GATE_LOW_VOLTAGE,
            "the gate waits for a trigger"
        );
        set_trigger(&mut arp, 5.0);
        arp.update(SR);
        set_trigger(&mut arp, 0.0);
        assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);

        assert_eq!(pick(&mut arp, 2.0), E, "index holds");
        arp.params.input = poly(&[G + 1.0, C + 1.0, E + 1.0]);
        arp.params.gate = Some(poly(&[0.0, 0.0, 0.0]));
        arp.update(SR);
        assert_eq!(arp.outputs.output.get(0), E, "input holds");
        assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE, "gate holds");

        arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
        arp.params.index = poly(&[1.0]);
        set_trigger(&mut arp, 5.0);
        arp.update(SR);
        assert_eq!(
            arp.outputs.output.get(0),
            G + 1.0,
            "an edge reads all three"
        );

        set_trigger(&mut arp, 0.0);
        arp.params.gate = Some(poly(&[0.0, 0.0, 0.0]));
        arp.update(SR);
        assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
        set_trigger(&mut arp, 5.0);
        arp.update(SR);
        assert_eq!(arp.outputs.gate.get(0), GATE_LOW_VOLTAGE);
        assert_eq!(
            arp.outputs.output.get(0),
            G + 1.0,
            "the pitch holds with nothing held"
        );
    }

    #[test]
    fn lanes_a_patch_update_adds_pick_a_note_but_wait_to_gate() {
        let mut arp = make_arp(&[0.0]);
        set_trigger(&mut arp, 5.0);
        arp.update(SR);
        assert_eq!(arp.outputs.output.get(0), C);
        assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);

        let mut next = make_arp(&[1.0, 1.0, 2.0]);
        set_trigger(&mut next, 5.0);
        std::mem::swap(&mut next.state, &mut arp.state);
        next.update(SR);
        let lanes = |arp: &Arp, port: &PolyOutput| -> Vec<f32> {
            (0..arp.lane_count()).map(|l| port.get(l)).collect()
        };
        assert_eq!(lanes(&next, &next.outputs.output), vec![C, E, G]);
        assert_eq!(
            lanes(&next, &next.outputs.gate),
            vec![GATE_HIGH_VOLTAGE, GATE_LOW_VOLTAGE, GATE_LOW_VOLTAGE],
            "the old lane holds; the new ones wait for a trigger"
        );

        set_trigger(&mut next, 0.0);
        next.update(SR);
        set_trigger(&mut next, 5.0);
        next.update(SR);
        assert_eq!(lanes(&next, &next.outputs.output), vec![E, E, G]);
        assert_eq!(lanes(&next, &next.outputs.gate), vec![GATE_HIGH_VOLTAGE; 3]);
    }

    #[test]
    fn unsorted_counts_through_the_notes_in_lane_order() {
        let mut arp = make_arp(&[0.0]);
        arp.params.sort = false;
        // Lanes hold G, C and E.
        let picks: Vec<f32> = [0.0, 1.0, 2.0, 3.0, -1.0]
            .iter()
            .map(|&i| pick(&mut arp, i))
            .collect();
        assert_eq!(picks, vec![G, C, E, G + 1.0, E - 1.0]);

        arp.params.gate = Some(poly(&[0.0, 5.0, 5.0]));
        assert_eq!(
            pick(&mut arp, 0.0),
            C,
            "a released lane drops out of the order"
        );
    }

    #[test]
    fn octaves_loop_the_index_up_and_down() {
        let mut arp = make_arp(&[0.0]);
        arp.params.octaves = Some(poly(&[2.0]));
        let up: Vec<f32> = (0..7).map(|i| pick(&mut arp, i as f32)).collect();
        assert_eq!(up, vec![C, E, G, C + 1.0, E + 1.0, G + 1.0, C]);
        let down: Vec<f32> = (1..8).map(|i| pick(&mut arp, -(i as f32))).collect();
        assert_eq!(
            down,
            vec![
                G - 1.0,
                E - 1.0,
                C - 1.0,
                G - 2.0,
                E - 2.0,
                C - 2.0,
                G - 1.0
            ]
        );
    }

    #[test]
    fn octaves_round_down_and_stay_in_range() {
        let mut arp = make_arp(&[0.0]);
        arp.params.octaves = Some(poly(&[1.9]));
        assert_eq!(pick(&mut arp, 3.0), C, "1.9 loops after one octave");
        arp.params.octaves = Some(poly(&[0.0]));
        assert_eq!(pick(&mut arp, 4.0), E, "below 1 reads as 1");
        arp.params.octaves = Some(poly(&[f32::NAN]));
        assert_eq!(
            pick(&mut arp, 4.0),
            E + 1.0,
            "a non-finite span reads as the most"
        );
        arp.params.octaves = Some(poly(&[1.0]));
        for huge in [1e12, -1e12] {
            let note = pick(&mut arp, huge);
            assert!(
                (C - 1.0..=G).contains(&note),
                "{huge} loops within one octave"
            );
        }
        arp.params.octaves = None;
        assert_eq!(pick(&mut arp, 29.0), G + 9.0, "unset climbs ten octaves");
        assert_eq!(pick(&mut arp, 30.0), C, "then loops");
    }
}
