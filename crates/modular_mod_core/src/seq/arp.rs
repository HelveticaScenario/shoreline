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
                  `._gate` goes low. It also restarts each time `index` moves to \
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
    lane_state: Box<[LaneState]>,
}

struct ArpState {
    /// One per input lane, reading the matching gate lane.
    gate_triggers: [SchmittTrigger; PORT_MAX_LANES],
    /// Reads `trigger`.
    trigger: SchmittTrigger,
}

impl Default for ArpState {
    fn default() -> Self {
        Self {
            gate_triggers: [SchmittTrigger::default(); PORT_MAX_LANES],
            trigger: SchmittTrigger::default(),
        }
    }
}

#[derive(Default)]
struct LaneState {
    /// Whether the lane has had its first note, which it picks at once, its
    /// gate low until it reads its inputs.
    picked: bool,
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
        let mut due = false;
        for lane in &mut self.lane_state {
            // An edge while a lane still reads doesn't start it over, so it
            // picks a note however fast the edges come.
            if lane.reads == 0 {
                lane.reads = reads;
            }
            due |= lane.reads > 0 || !lane.picked;
        }
        if due {
            self.read(sample_rate);
        }

        for (i, lane) in self.lane_state.iter_mut().enumerate() {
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

    /// Picks each new lane's first note, then moves every lane with `reads`
    /// left towards its next.
    fn read(&mut self, sample_rate: f32) {
        let Self {
            params,
            state,
            lane_state,
            ..
        } = self;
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

        for (i, lane) in lane_state.iter_mut().enumerate() {
            if !lane.picked {
                lane.picked = true;
                lane.pick(params, i, step(params, i), notes);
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
            if !step_on || held == 0 {
                lane.playing = false;
                lane.dip = 0;
                continue;
            }
            let index = step(params, i);
            // Only a high gate drops, so it rises between dips however fast
            // `index` moves.
            if lane.high && index.is_some_and(|index| index != lane.index) {
                lane.dip = min_gate_samples(sample_rate);
            }
            // While reads are left some notes may be starting a step of their
            // own: keep the last note rather than pick from an incomplete
            // chord.
            if lane.reads == 0 {
                lane.playing = true;
                lane.pick(params, i, index, notes);
            }
        }
    }
}

/// The whole index of lane `i`, unless it is not finite.
fn step(params: &ArpParams, i: usize) -> Option<f32> {
    Some(params.index.get_value(i).floor()).filter(|index| index.is_finite())
}

impl LaneState {
    /// Picks lane `i`'s note from `notes`, at its whole `index`.
    fn pick(&mut self, params: &ArpParams, i: usize, index: Option<f32>, notes: &[f32]) {
        let Some(index) = index.filter(|_| !notes.is_empty()) else {
            return;
        };
        let octaves = params.octaves.value_or(i, ArpParams::OCTAVES_DEFAULT);
        let octaves = if octaves.is_finite() {
            octaves.floor().clamp(1.0, MAX_OCTAVES)
        } else {
            MAX_OCTAVES
        };
        self.pitch = picked(notes, index, octaves);
        self.index = index;
    }
}

#[cfg(test)]
mod tests;
