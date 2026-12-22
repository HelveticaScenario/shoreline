use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::{
    GATE_HIGH_VOLTAGE, GATE_LOW_VOLTAGE, SchmittState, SchmittTrigger, min_gate_samples,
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
        "turns steps on and off: while it is low the pitch holds and the `gate` output stays low, one lane per `index` lane. Unset, it takes the `_gate` of the module playing `index`, such as a pattern, so its rests are rests here; `undefined` leaves it unpatched",
        type = gate,
        gate_from = index,
    )]
    #[deserr(default)]
    index_gate: Option<PolySignal>,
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
    #[output("gate", "high while a step plays and any note is held, dropping for a moment each time `index` moves to another note so an envelope retriggers", type = gate)]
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
                  `gate` goes low. `gate` also restarts each time `index` moves to \
                  another note; a pattern's own gate restarts its repeated steps too and \
                  brings its rests, ready to play an envelope.",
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
            title: "A pattern with rests, plucking each step",
            code: r#"
                const arp = $arp('c3:m7', $`0 2 ~ 4 1 3 ~ 5`)
                pluck: $saw(arp)
                  .lpf('c6')
                  .amp($perc(arp, { decay: 0.4 }))
            "#,
        },
        DocExample {
            title: "Your own order over the keys you hold",
            code: r#"
                const midi = $midiCV({ lanes: 4 })
                const order = $step([0, 2, 1, 4], $clock._beatTrigger)
                const arp = $arp(midi, order)
                keys: $pulse(arp).amp($perc(arp, { decay: 0.3 }))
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
    /// Reads `trigger`.
    trigger: SchmittTrigger,
    /// How many lanes the last sample played. A lane past them picks its
    /// first note at once, with its gate low until it reads its inputs.
    picked_lanes: usize,
    lanes: [LaneState; PORT_MAX_LANES],
}

impl Default for ArpState {
    fn default() -> Self {
        Self {
            gate_triggers: [SchmittTrigger::default(); PORT_MAX_LANES],
            trigger: SchmittTrigger::default(),
            picked_lanes: 0,
            lanes: [LaneState::default(); PORT_MAX_LANES],
        }
    }
}

#[derive(Clone, Copy, Default)]
struct LaneState {
    /// Reads the lane's `index_gate`.
    index_gate: SchmittTrigger,
    /// The last picked note, which holds while the lane rests, while nothing
    /// is held or while `index` is not finite.
    pitch: f32,
    /// The whole index that picked `pitch`.
    index: f32,
    /// Whether a step plays with a note held.
    playing: bool,
    /// Samples the `gate` output still stays low before `playing` shows.
    dip: u32,
    /// Whether the last sample's `gate` output was high.
    high: bool,
    /// Samples left in which the lane reads its inputs. It picks its note at
    /// the first that finds `index_gate` and every note's gate high, and at
    /// the last from the notes held by then.
    reads: u32,
}

message_handlers!(impl Arp {});

impl Arp {
    fn update(&mut self, sample_rate: f32) {
        let reads = match &self.params.trigger {
            // A pattern holds its gate low for `min_gate_samples` as each step
            // starts, so an edge landing on a step reads until that has passed.
            Some(trigger) if self.state.trigger.process(trigger.get_value()) => {
                min_gate_samples(sample_rate) + 1
            }
            Some(_) => 0,
            None => 1,
        };
        let lanes = self.lane_count();
        let picked_lanes = self.state.picked_lanes;
        self.state.picked_lanes = lanes;
        if reads > 0 {
            for lane in &mut self.state.lanes[..lanes] {
                // An edge while a lane still reads doesn't start it over, so
                // it picks a note however fast the edges come.
                if lane.reads == 0 {
                    lane.reads = reads;
                }
            }
        }
        if lanes > picked_lanes || self.state.lanes[..lanes].iter().any(|l| l.reads > 0) {
            self.read(lanes, picked_lanes, sample_rate);
        }

        for (i, lane) in self.state.lanes[..lanes].iter_mut().enumerate() {
            lane.high = lane.playing && lane.dip == 0;
            let gate = if lane.high {
                GATE_HIGH_VOLTAGE
            } else {
                GATE_LOW_VOLTAGE
            };
            lane.dip = lane.dip.saturating_sub(1);
            self.outputs.output.set(i, lane.pitch);
            self.outputs.gate.set(i, gate);
        }
    }

    /// Picks the first note of each lane from `picked_lanes` up, then moves
    /// every lane with `reads` left towards its next note.
    fn read(&mut self, lanes: usize, picked_lanes: usize, sample_rate: f32) {
        let Self { params, state, .. } = self;
        let mut notes = [0.0; PORT_MAX_LANES];
        let held = held_notes(
            &params.input,
            params.sort,
            params.gate.as_ref(),
            &mut state.gate_triggers,
            &mut notes,
        );
        let notes = &notes[..held];
        let all_held = held == params.input.lanes().clamp(1, PORT_MAX_LANES);

        for (i, lane) in state.lanes[..lanes].iter_mut().enumerate() {
            if i >= picked_lanes {
                lane.playing = false;
                lane.high = false;
                lane.pick(params, i, notes);
            }
            if lane.reads == 0 {
                continue;
            }
            lane.reads -= 1;
            let step_on = match &params.index_gate {
                Some(gate) => lane.index_gate.process_with_edge(gate.get_value(i)).0,
                None => true,
            };
            if step_on && all_held {
                lane.reads = 0;
            }
            let moved = if !step_on || held == 0 {
                lane.playing = false;
                lane.dip = 0;
                false
            } else if lane.reads == 0 {
                lane.playing = true;
                lane.pick(params, i, notes)
            } else {
                // Some notes may be starting a step of their own: keep the
                // last note rather than pick from an incomplete chord.
                step(params, i).is_some_and(|index| index != lane.index)
            };
            // Only a high gate drops, so it rises between dips however fast
            // `index` moves.
            if moved && lane.high {
                lane.dip = min_gate_samples(sample_rate);
            }
        }
    }
}

/// The whole index of lane `i`, unless it is not finite.
fn step(params: &ArpParams, i: usize) -> Option<f32> {
    Some(params.index.get_value(i).floor()).filter(|index| index.is_finite())
}

impl LaneState {
    /// Picks lane `i`'s note from `notes`, returning whether `index` moved to
    /// another whole number.
    fn pick(&mut self, params: &ArpParams, i: usize, notes: &[f32]) -> bool {
        let Some(index) = step(params, i).filter(|_| !notes.is_empty()) else {
            return false;
        };
        let octaves = params.octaves.value_or(i, ArpParams::OCTAVES_DEFAULT);
        let octaves = if octaves.is_finite() {
            octaves.floor().clamp(1.0, MAX_OCTAVES)
        } else {
            MAX_OCTAVES
        };
        self.pitch = picked(notes, index, octaves);
        let moved = index != self.index;
        self.index = index;
        moved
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
            index_gate: None,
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
        assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
        assert_eq!(pick(&mut arp, 1.0), G);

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
        gates(&mut arp, DIP + 1);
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
        assert_eq!(
            lanes(&next, &next.outputs.gate),
            vec![GATE_LOW_VOLTAGE, GATE_HIGH_VOLTAGE, GATE_HIGH_VOLTAGE],
            "the lane that was playing moved, so its gate restarts"
        );
        assert_eq!(gates(&mut next, DIP).last(), Some(&true));
        assert_eq!(lanes(&next, &next.outputs.gate), vec![GATE_HIGH_VOLTAGE; 3]);
    }

    /// How long the gate drops when `index` moves, in samples.
    const DIP: usize = 16;

    /// Whether lane 0's gate is high on each of the next `samples` samples.
    fn gates(arp: &mut Arp, samples: usize) -> Vec<bool> {
        (0..samples)
            .map(|_| {
                arp.update(SR);
                arp.outputs.gate.get(0) == GATE_HIGH_VOLTAGE
            })
            .collect()
    }

    /// Low for a whole dip, then high.
    fn dip_then_high() -> Vec<bool> {
        let mut dip = vec![false; DIP];
        dip.push(true);
        dip
    }

    #[test]
    fn gate_drops_for_a_moment_when_the_index_moves() {
        let mut arp = make_arp(&[2.0]);
        assert_eq!(gates(&mut arp, 40), vec![true; 40], "no drop to start");

        arp.params.index = poly(&[2.9]);
        assert_eq!(gates(&mut arp, 5), vec![true; 5], "the same whole number");

        arp.params.index = poly(&[1.0]);
        assert_eq!(gates(&mut arp, DIP + 1), dip_then_high());
        assert_eq!(arp.outputs.output.get(0), E);

        arp.params.index = poly(&[f32::NAN]);
        assert_eq!(gates(&mut arp, 5), vec![true; 5]);
        arp.params.index = poly(&[1.0]);
        assert_eq!(gates(&mut arp, 5), vec![true; 5]);
    }

    #[test]
    fn a_fast_index_still_lets_the_gate_rise() {
        let mut arp = make_arp(&[0.0]);
        let highs = (0..1000)
            .filter(|&i| {
                pick(&mut arp, i as f32);
                arp.outputs.gate.get(0) == GATE_HIGH_VOLTAGE
            })
            .count();
        assert_eq!(highs, 1000_usize.div_ceil(DIP + 1));
    }

    #[test]
    fn a_move_while_nothing_is_held_adds_no_drop() {
        let mut arp = make_arp(&[0.0]);
        arp.params.gate = Some(poly(&[5.0]));
        arp.update(SR);
        arp.params.gate = Some(poly(&[0.0]));
        assert_eq!(pick(&mut arp, 1.0), C, "the pitch holds");
        arp.params.gate = Some(poly(&[5.0]));
        assert_eq!(gates(&mut arp, 5), vec![true; 5]);
        assert_eq!(arp.outputs.output.get(0), E);
    }

    #[test]
    fn index_gate_rests_each_lane_and_holds_its_pitch() {
        let mut arp = make_arp(&[0.0, 1.0]);
        arp.params.index_gate = Some(poly(&[5.0, 5.0, 5.0]));
        assert_eq!(arp_derive_lane_count(&arp.params), 2);
        arp.update(SR);

        arp.params.index_gate = Some(poly(&[0.0, 5.0]));
        arp.params.index = poly(&[2.0, 1.0]);
        arp.params.input = poly(&[C + 1.0, E + 1.0, G + 1.0]);
        arp.update(SR);
        assert_eq!(arp.outputs.output.get(0), C, "a resting lane holds");
        assert_eq!(arp.outputs.output.get(1), E + 1.0);
        assert_eq!(arp.outputs.gate.get(0), GATE_LOW_VOLTAGE);
        assert_eq!(arp.outputs.gate.get(1), GATE_HIGH_VOLTAGE);

        arp.params.index_gate = Some(poly(&[5.0, 5.0]));
        arp.update(SR);
        assert_eq!(
            arp.outputs.output.get(0),
            G + 1.0,
            "the pitch moves with the gate"
        );
        assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
    }

    #[test]
    fn index_gate_retriggers_repeated_and_legato_steps() {
        let mut arp = make_arp(&[1.0]);
        arp.params.index_gate = Some(poly(&[5.0]));
        assert_eq!(gates(&mut arp, 3), vec![true; 3]);
        arp.params.index_gate = Some(poly(&[0.0]));
        assert_eq!(gates(&mut arp, 3), vec![false; 3]);
        arp.params.index_gate = Some(poly(&[5.0]));
        assert_eq!(gates(&mut arp, 3), vec![true; 3]);

        arp.params.index = poly(&[2.0]);
        assert_eq!(gates(&mut arp, DIP + 1), dip_then_high());
    }

    #[test]
    fn a_resting_index_gate_still_picks_a_first_note() {
        let mut arp = make_arp(&[1.0]);
        arp.params.index_gate = Some(poly(&[0.0]));
        assert_eq!(gates(&mut arp, 1), vec![false]);
        assert_eq!(arp.outputs.output.get(0), E);
    }

    #[test]
    fn index_gate_needs_a_held_note() {
        let mut arp = make_arp(&[1.0]);
        arp.params.index_gate = Some(poly(&[5.0]));
        arp.params.gate = Some(poly(&[0.0]));
        assert_eq!(gates(&mut arp, 3), vec![false; 3]);
    }

    #[test]
    fn a_trigger_restarts_the_gate_only_when_the_index_moved() {
        let mut arp = make_arp(&[0.0]);
        set_trigger(&mut arp, 5.0);
        assert_eq!(gates(&mut arp, 2), vec![true; 2]);

        set_trigger(&mut arp, 0.0);
        arp.params.index = poly(&[2.0]);
        assert_eq!(gates(&mut arp, 2), vec![true; 2], "the index waits");
        set_trigger(&mut arp, 5.0);
        assert_eq!(gates(&mut arp, DIP + 1), dip_then_high());
        assert_eq!(arp.outputs.output.get(0), G);

        set_trigger(&mut arp, 0.0);
        arp.update(SR);
        set_trigger(&mut arp, 5.0);
        assert_eq!(gates(&mut arp, 5), vec![true; 5]);
    }

    #[test]
    fn a_trigger_waits_for_every_note_of_a_chord() {
        let mut arp = make_arp(&[0.0]);
        // Lanes hold G, C and E.
        arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
        set_trigger(&mut arp, 5.0);
        arp.update(SR);
        set_trigger(&mut arp, 0.0);
        arp.update(SR);

        // C starts another step as the edge lands, moving to D.
        let next = [G, 2.0 / 12.0, E];
        arp.params.input = poly(&next);
        arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
        set_trigger(&mut arp, 5.0);
        for _ in 0..DIP {
            arp.update(SR);
            assert_eq!(arp.outputs.output.get(0), C, "the last note holds");
            assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
        }
        arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
        assert_eq!(gates(&mut arp, 1), vec![true]);
        assert_eq!(arp.outputs.output.get(0), next[1]);
    }

    #[test]
    fn a_trigger_restarts_the_gate_at_once_while_notes_start() {
        let mut arp = make_arp(&[0.0]);
        arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
        set_trigger(&mut arp, 5.0);
        arp.update(SR);
        set_trigger(&mut arp, 0.0);
        arp.update(SR);
        arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
        arp.params.index = poly(&[1.0]);
        set_trigger(&mut arp, 5.0);
        assert_eq!(gates(&mut arp, DIP), vec![false; DIP]);
        assert_eq!(arp.outputs.output.get(0), C);
        assert_eq!(gates(&mut arp, 3), vec![true; 3]);
        assert_eq!(arp.outputs.output.get(0), G, "from E and G");
    }

    #[test]
    fn fast_triggers_still_pick_with_a_note_released() {
        let mut arp = make_arp(&[0.0]);
        arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
        for i in 0..40 {
            set_trigger(&mut arp, if i % 4 < 2 { 5.0 } else { 0.0 });
            arp.update(SR);
        }
        assert_eq!(arp.outputs.output.get(0), E);
        assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
        arp.params.gate = Some(poly(&[0.0]));
        for i in 0..40 {
            set_trigger(&mut arp, if i % 4 < 2 { 5.0 } else { 0.0 });
            arp.update(SR);
        }
        assert_eq!(arp.outputs.gate.get(0), GATE_LOW_VOLTAGE);
    }

    #[test]
    fn a_trigger_samples_the_index_gate() {
        let mut arp = make_arp(&[0.0]);
        arp.params.index_gate = Some(poly(&[5.0]));
        set_trigger(&mut arp, 5.0);
        arp.update(SR);
        set_trigger(&mut arp, 0.0);
        arp.params.index_gate = Some(poly(&[0.0]));
        assert_eq!(gates(&mut arp, 3), vec![true; 3], "it holds between edges");

        set_trigger(&mut arp, 5.0);
        arp.params.index = poly(&[1.0]);
        assert_eq!(gates(&mut arp, DIP + 1), vec![false; DIP + 1], "a rest");
        assert_eq!(arp.outputs.output.get(0), C);
        arp.params.index_gate = Some(poly(&[5.0]));
        assert_eq!(gates(&mut arp, 3), vec![false; 3], "past the edge's reads");
    }

    #[test]
    fn a_trigger_on_a_pattern_step_plays_it() {
        let mut arp = make_arp(&[0.0]);
        arp.params.index_gate = Some(poly(&[0.0]));
        set_trigger(&mut arp, 5.0);
        assert_eq!(gates(&mut arp, DIP), vec![false; DIP]);
        arp.params.index = poly(&[1.0]);
        arp.params.index_gate = Some(poly(&[5.0]));
        assert_eq!(gates(&mut arp, 3), vec![true; 3]);
        assert_eq!(arp.outputs.output.get(0), E);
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
