use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::{GATE_HIGH_VOLTAGE, GATE_LOW_VOLTAGE, SchmittTrigger};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PORT_MAX_LANES, PolyOutput, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;

use super::{expanded, held_notes};

/// The furthest `index` reaches from the lowest note, in octaves either way.
const MAX_INDEX_OCTAVES: f32 = 10.0;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct ArpPickerParams {
    #[input("the notes to pick from, one per lane, in any order", type = pitch)]
    input: PolySignal,
    #[input(
        "which note to play, rounded down: 0 is the lowest, each step up the next; past the top the notes repeat an octave higher, below 0 an octave lower. Each lane picks a note of its own",
        type = control,
        control_range = (0.0, 8.0),
    )]
    index: PolySignal,
    #[input(
        "turns notes on and off: input lane N can be picked only while gate lane N is high",
        type = gate,
    )]
    #[deserr(default)]
    gate: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ArpPickerOutputs {
    #[output("output", "the picked note", type = pitch, default)]
    output: PolyOutput,
    #[output("gate", "high while any note is held", type = gate)]
    gate: PolyOutput,
}

/// One lane per `index` lane.
fn arp_picker_derive_lane_count(params: &ArpPickerParams) -> usize {
    params.index.lanes().clamp(1, PORT_MAX_LANES)
}

const ARP_PICKER_DOCS: ModuleDocs = ModuleDocs {
    summary: "Picks notes from a chord",
    description: "Plays the note of a chord that `index` points at, counting up from the \
                  lowest, so any sequence or modulator can play the chord in its own order. \
                  Patch `gate` to pick only from the notes held, as from `$midiCV`; with \
                  every note released the pitch holds and `gate` goes low.",
    categories: &[ReferenceCategory::Sequencer],
    sections: &[],
    examples: &[
        DocExample {
            title: "A ramp climbing a chord over two octaves",
            code: r#"
                lead: $saw(
                  $arpPicker('c3:M7', $saw('0.5hz').range(0, 8)),
                ).lpf('c5', 2)
            "#,
        },
        DocExample {
            title: "Your own order over the keys you hold",
            code: r#"
                const midi = $midiCV({ lanes: 4 })
                const pick = $arpPicker(
                  midi,
                  $step([0, 2, 1, 4], $clock._beatTrigger),
                  { gate: midi._gate },
                )
                keys: $pulse(pick)
                  .amp($perc($clock._beatTrigger, { decay: 0.3 }))
                  .amp(pick._gate)
            "#,
        },
    ],
};

#[module(name = "$arpPicker", stereo = mono, docs = ARP_PICKER_DOCS, lanes_derive = arp_picker_derive_lane_count, args(input, index), experimental)]
pub struct ArpPicker {
    outputs: ArpPickerOutputs,
    params: ArpPickerParams,
    state: ArpPickerState,
}

struct ArpPickerState {
    /// One per input lane, reading the matching gate lane.
    gate_triggers: [SchmittTrigger; PORT_MAX_LANES],
    /// Each lane's last picked note, which holds while nothing is held or
    /// `index` is not finite.
    pitches: [f32; PORT_MAX_LANES],
}

impl Default for ArpPickerState {
    fn default() -> Self {
        Self {
            gate_triggers: [SchmittTrigger::default(); PORT_MAX_LANES],
            pitches: [0.0; PORT_MAX_LANES],
        }
    }
}

message_handlers!(impl ArpPicker {});

impl ArpPicker {
    fn update(&mut self, _sample_rate: f32) {
        let mut notes = [0.0; PORT_MAX_LANES];
        let held = held_notes(
            &self.params.input,
            self.params.gate.as_ref(),
            &mut self.state.gate_triggers,
            &mut notes,
        );
        let notes = &notes[..held];
        let reach = held as f32 * MAX_INDEX_OCTAVES;
        let gate = if held > 0 {
            GATE_HIGH_VOLTAGE
        } else {
            GATE_LOW_VOLTAGE
        };

        for lane in 0..self.lane_count() {
            let index = self.params.index.get_value(lane);
            if held > 0 && index.is_finite() {
                let index = index.floor().clamp(-reach, reach) as i64;
                self.state.pitches[lane] = expanded(notes, index);
            }
            self.outputs.output.set(lane, self.state.pitches[lane]);
            self.outputs.gate.set(lane, gate);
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
    fn make_picker(index: &[f32]) -> ArpPicker {
        let params = ArpPickerParams {
            input: poly(&[G, C, E]),
            index: poly(index),
            gate: None,
        };
        let lanes = arp_picker_derive_lane_count(&params);
        let mut outputs = ArpPickerOutputs::default();
        outputs.set_all_lanes(lanes);
        ArpPicker {
            params,
            outputs,
            state: ArpPickerState::default(),
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        }
    }

    fn pick(picker: &mut ArpPicker, index: f32) -> f32 {
        picker.params.index = poly(&[index]);
        picker.update(SR);
        picker.outputs.output.get(0)
    }

    #[test]
    fn index_counts_up_from_the_lowest_note() {
        let mut picker = make_picker(&[0.0]);
        let picks: Vec<f32> = [0.0, 1.0, 2.0, 1.5, 2.99]
            .iter()
            .map(|&i| pick(&mut picker, i))
            .collect();
        assert_eq!(picks, vec![C, E, G, E, G]);
    }

    #[test]
    fn indices_past_either_end_change_octave() {
        let mut picker = make_picker(&[0.0]);
        assert_eq!(pick(&mut picker, 3.0), C + 1.0);
        assert_eq!(pick(&mut picker, 7.0), E + 2.0);
        assert_eq!(pick(&mut picker, -1.0), G - 1.0);
        assert_eq!(pick(&mut picker, -0.5), G - 1.0);
        assert_eq!(pick(&mut picker, -3.0), C - 1.0);
    }

    #[test]
    fn each_index_lane_picks_its_own_note() {
        let mut picker = make_picker(&[0.0, 2.0, 4.0]);
        picker.update(SR);
        let out: Vec<f32> = (0..3).map(|l| picker.outputs.output.get(l)).collect();
        assert_eq!(out, vec![C, G, E + 1.0]);
    }

    #[test]
    fn gate_picks_only_from_held_notes_and_holds_when_released() {
        let mut picker = make_picker(&[0.0]);
        // Lanes hold G, C and E.
        picker.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
        assert_eq!(pick(&mut picker, 0.0), E);
        assert_eq!(pick(&mut picker, 1.0), G);
        assert_eq!(picker.outputs.gate.get(0), GATE_HIGH_VOLTAGE);

        picker.params.gate = Some(poly(&[0.0, 0.0, 0.0]));
        assert_eq!(pick(&mut picker, 0.0), G);
        assert_eq!(picker.outputs.gate.get(0), GATE_LOW_VOLTAGE);
    }

    #[test]
    fn non_finite_index_holds_the_pitch() {
        let mut picker = make_picker(&[0.0]);
        assert_eq!(pick(&mut picker, 1.0), E);
        assert_eq!(pick(&mut picker, f32::NAN), E);
        assert_eq!(pick(&mut picker, f32::INFINITY), E);
    }
}
