//! `_pianoroll`: records the notes a pitch signal plays, for the editor's
//! piano roll. The audio thread appends each note to a fixed ring as it
//! starts and closes it as it ends; the main thread names the stacks on poll.

use std::any::Any;

use deserr::Deserr;
use schemars::JsonSchema;
use serde_json::{Value, json};

use crate::dsp::utils::SchmittTrigger;
use crate::module_docs::{DocExample, ModuleDocs};
use crate::module_state::{ModuleLiveState, ModuleStateMeta};
use crate::poly::{LaneSum, PolySignal};
use crate::reference_category::ReferenceCategory;

use super::chord_naming::{chord_spans, midi_of_volts};

/// Notes a roll remembers; the oldest drop off as new ones start.
pub const MAX_ROLL_NOTES: usize = 512;

/// Without a gate, how far in semitones the pitch must move from the note it
/// sounds before a new note starts. Over half a semitone, so a pitch sitting
/// between two notes does not flicker between them.
const NEW_NOTE_DISTANCE: f64 = 0.6;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct PianorollParams {
    #[input("pitch of each voice", type = pitch)]
    pitch: PolySignal,
    #[input(
        "high while a note sounds; unset, a note starts whenever the pitch moves to another semitone",
        type = gate,
    )]
    #[deserr(default)]
    gate: Option<PolySignal>,
    #[input(
        "position in bars; follows the global clock by default",
        type = control,
        range = (0.0, ..),
        control_range = (0.0, 1.0),
    )]
    #[default_connection(module = RootClock, port = "playhead", lane = 0)]
    #[deserr(default)]
    playhead: Option<LaneSum>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PianorollOutputs {
    #[output("playhead", "the position notes are recorded at, in bars", type = cv, default)]
    playhead: f32,
}

/// One recorded note. `end` is NaN while the note still sounds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RollNote {
    pub lane: u8,
    /// Semitones from `c4`, rounded at the note's start.
    pub semitone: i16,
    /// Bars, on the playhead's clock.
    pub start: f64,
    pub end: f64,
    /// Increases with every note the roll records, so a lane can tell its open
    /// note from one that has since taken its ring slot.
    id: u32,
}

impl RollNote {
    const EMPTY: Self = Self {
        lane: 0,
        semitone: 0,
        start: 0.0,
        end: 0.0,
        id: 0,
    };
}

/// The ring of recorded notes: `len` of them, the newest just before `head`.
#[derive(Clone, Copy)]
pub struct RollNotes {
    notes: [RollNote; MAX_ROLL_NOTES],
    head: usize,
    len: usize,
    next_id: u32,
}

impl Default for RollNotes {
    fn default() -> Self {
        Self {
            notes: [RollNote::EMPTY; MAX_ROLL_NOTES],
            head: 0,
            len: 0,
            next_id: 1,
        }
    }
}

impl RollNotes {
    fn clear(&mut self) {
        self.len = 0;
    }

    /// Record a note that has just started; returns its slot and id.
    fn start(&mut self, lane: usize, semitone: i16, at: f64) -> (usize, u32) {
        let slot = self.head;
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        self.notes[slot] = RollNote {
            lane: lane as u8,
            semitone,
            start: at,
            end: f64::NAN,
            id,
        };
        self.head = (self.head + 1) % MAX_ROLL_NOTES;
        self.len = (self.len + 1).min(MAX_ROLL_NOTES);
        (slot, id)
    }

    /// End the note at `slot` if it is still note `id`.
    fn end(&mut self, slot: usize, id: u32, at: f64) {
        let note = &mut self.notes[slot];
        if note.id == id && self.len > 0 {
            note.end = at;
        }
    }

    /// The recorded notes, oldest first.
    pub fn iter(&self) -> impl Iterator<Item = &RollNote> {
        let first = (self.head + MAX_ROLL_NOTES - self.len) % MAX_ROLL_NOTES;
        (0..self.len).map(move |i| &self.notes[(first + i) % MAX_ROLL_NOTES])
    }
}

/// The note a lane is sounding: its ring slot and id, and its pitch.
#[derive(Clone, Copy)]
struct OpenNote {
    slot: usize,
    id: u32,
    semitone: i16,
}

#[derive(Default)]
struct PianorollLane {
    gate: SchmittTrigger,
    open: Option<OpenNote>,
}

struct PianorollState {
    /// Boxed and built on the main thread, so the audio thread never allocates.
    notes: Box<RollNotes>,
    playhead: f64,
}

impl Default for PianorollState {
    fn default() -> Self {
        Self {
            notes: Box::default(),
            playhead: f64::NAN,
        }
    }
}

const PIANOROLL_DOCS: ModuleDocs = ModuleDocs {
    summary: "Notes for the piano roll",
    description: "Records the notes a pitch signal plays for the editor's piano roll. The DSL \
                  inserts one for each `.pianoroll()` on a signal.",
    categories: &[ReferenceCategory::Utility],
    sections: &[],
    examples: &[DocExample {
        title: "A quantized LFO melody",
        code: r#"
            const melody = $quantizer(
              $sine('0.13hz').range('c3', 'c5'),
              'C(major)',
            )
            lead: $sine(melody.pianoroll())
        "#,
    }],
};

#[module(
    name = "_pianoroll",
    stereo = mono,
    docs = PIANOROLL_DOCS,
    args(pitch),
    stateful,
)]
pub struct Pianoroll {
    outputs: PianorollOutputs,
    params: PianorollParams,
    state: PianorollState,
    lane_state: Box<[PianorollLane]>,
}

impl Pianoroll {
    fn update(&mut self, _sample_rate: f32) {
        let now = self
            .params
            .playhead
            .as_ref()
            .map_or(0.0, LaneSum::get_value_f64);
        // The clock started over: what came before no longer lines up.
        if now < self.state.playhead {
            self.state.notes.clear();
            for lane in self.lane_state.iter_mut() {
                lane.open = None;
            }
        }
        self.state.playhead = now;
        self.outputs.playhead = now as f32;

        let lanes = self.lane_count().min(self.lane_state.len());
        for (index, lane) in self.lane_state.iter_mut().take(lanes).enumerate() {
            let semitones = self.params.pitch.get_value_f64(index) * 12.0;
            let sounding = match &self.params.gate {
                Some(gate) => lane.gate.process_with_edge(gate.get_value(index)).0,
                None => true,
            };
            let notes = &mut self.state.notes;
            match lane.open {
                Some(open) if !sounding => {
                    notes.end(open.slot, open.id, now);
                    lane.open = None;
                }
                Some(open) if (semitones - f64::from(open.semitone)).abs() > NEW_NOTE_DISTANCE => {
                    notes.end(open.slot, open.id, now);
                    lane.open = Some(open_note(notes, index, semitones, now));
                }
                None if sounding => {
                    lane.open = Some(open_note(notes, index, semitones, now));
                }
                _ => {}
            }
        }
    }
}

fn open_note(notes: &mut RollNotes, lane: usize, semitones: f64, at: f64) -> OpenNote {
    let semitone = semitones.round().clamp(-128.0, 127.0) as i16;
    let (slot, id) = notes.start(lane, semitone, at);
    OpenNote { slot, id, semitone }
}

impl crate::types::StatefulModule for Pianoroll {
    fn write_module_state(&self, out: &mut dyn ModuleLiveState) {
        let Some(out) = out.as_any_mut().downcast_mut::<PianorollLive>() else {
            return;
        };
        out.notes = *self.state.notes;
        out.playhead = self.state.playhead;
    }
}

message_handlers!(impl Pianoroll {});

/// The roll as the audio thread last published it.
#[derive(Clone, Copy)]
pub struct PianorollLive {
    notes: RollNotes,
    playhead: f64,
}

impl Default for PianorollLive {
    fn default() -> Self {
        Self {
            notes: RollNotes::default(),
            playhead: f64::NAN,
        }
    }
}

impl ModuleLiveState for PianorollLive {
    fn reset(&mut self) {
        self.notes.clear();
        self.playhead = f64::NAN;
    }

    fn clone_box(&self) -> Box<dyn ModuleLiveState> {
        Box::new(*self)
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    fn as_any_mut(&mut self) -> &mut dyn Any {
        self
    }
}

struct PianorollMeta;

impl ModuleStateMeta for PianorollMeta {
    /// `{ playhead, notes: [[lane, semitone, start, end | null]], chords:
    /// [[start, end, name]] }`, times in bars; a note still sounding has a
    /// null end and its stack runs to the playhead.
    fn build_json(&self, live: &dyn ModuleLiveState) -> Value {
        let Some(live) = live.as_any().downcast_ref::<PianorollLive>() else {
            return Value::Null;
        };
        let playhead = live.playhead;
        let notes: Vec<Value> = live
            .notes
            .iter()
            .map(|n| {
                json!([
                    n.lane,
                    n.semitone,
                    n.start,
                    if n.end.is_nan() { None } else { Some(n.end) }
                ])
            })
            .collect();
        let spans: Vec<(f64, f64, i32)> = live
            .notes
            .iter()
            .map(|n| {
                let end = if n.end.is_nan() { playhead } else { n.end };
                (n.start, end, midi_of_volts(f64::from(n.semitone) / 12.0))
            })
            .filter(|&(start, end, _)| end > start)
            .collect();
        let chords: Vec<Value> = chord_spans(&spans)
            .into_iter()
            .map(|c| json!([c.start, c.end, c.name]))
            .collect();
        json!({
            "playhead": if playhead.is_finite() { Some(playhead) } else { None },
            "notes": notes,
            "chords": chords,
        })
    }
}

/// The editor-state halves of a `_pianoroll`, built on the main thread.
pub fn pianoroll_state_builder(
    _params: &Value,
) -> Option<(Box<dyn ModuleLiveState>, Box<dyn ModuleStateMeta>)> {
    Some((Box::new(PianorollLive::default()), Box::new(PianorollMeta)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{OutputStruct, Signal};

    fn make(lanes: usize, gated: bool) -> Pianoroll {
        let mut outputs = PianorollOutputs::default();
        outputs.set_all_lanes(lanes);
        Pianoroll {
            params: PianorollParams {
                pitch: PolySignal::mono(Signal::Volts(0.0)),
                gate: gated.then(|| PolySignal::mono(Signal::Volts(0.0))),
                playhead: Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(0.0)))),
            },
            outputs,
            state: PianorollState::default(),
            lane_state: (0..lanes).map(|_| PianorollLane::default()).collect(),
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        }
    }

    /// Run one sample at `bar` with `volts` of pitch and the gate at `gate`.
    fn step(roll: &mut Pianoroll, bar: f64, volts: f32, gate: f32) {
        roll.params.pitch = PolySignal::mono(Signal::Volts(volts));
        if roll.params.gate.is_some() {
            roll.params.gate = Some(PolySignal::mono(Signal::Volts(gate)));
        }
        roll.params.playhead = Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(
            bar as f32,
        ))));
        roll.update(48_000.0);
    }

    fn notes(roll: &Pianoroll) -> Vec<(i16, f64, f64)> {
        roll.state
            .notes
            .iter()
            .map(|n| (n.semitone, n.start, n.end))
            .collect()
    }

    #[test]
    fn a_gate_starts_and_ends_each_note() {
        let mut roll = make(1, true);
        step(&mut roll, 0.0, 0.0, 5.0);
        step(&mut roll, 0.25, 0.0, 0.0);
        step(&mut roll, 0.5, 0.0, 5.0);
        step(&mut roll, 0.75, 0.0, 0.0);
        let got = notes(&roll);
        assert_eq!(got, vec![(0, 0.0, 0.25), (0, 0.5, 0.75)]);
    }

    #[test]
    fn without_a_gate_a_note_starts_when_the_pitch_moves() {
        let mut roll = make(1, false);
        step(&mut roll, 0.0, 0.0, 0.0);
        step(&mut roll, 0.25, 0.0, 0.0);
        step(&mut roll, 0.5, 2.0 / 12.0, 0.0);
        let got = notes(&roll);
        assert_eq!(got.len(), 2);
        assert_eq!((got[0].0, got[0].2), (0, 0.5));
        assert_eq!(got[1].0, 2);
        assert!(got[1].2.is_nan());
    }

    #[test]
    fn a_pitch_between_two_notes_does_not_flicker() {
        let mut roll = make(1, false);
        for (i, semis) in [0.0, 0.55, 0.45, 0.58, 0.42].into_iter().enumerate() {
            step(&mut roll, i as f64 * 0.1, semis / 12.0, 0.0);
        }
        assert_eq!(notes(&roll).len(), 1);
    }

    #[test]
    fn a_gated_note_that_bends_away_starts_a_new_note() {
        let mut roll = make(1, true);
        step(&mut roll, 0.0, 0.0, 5.0);
        step(&mut roll, 0.5, 7.0 / 12.0, 5.0);
        let got = notes(&roll);
        assert_eq!(got[0], (0, 0.0, 0.5));
        assert_eq!(got[1].0, 7);
    }

    #[test]
    fn the_clock_starting_over_clears_the_roll() {
        let mut roll = make(1, true);
        step(&mut roll, 3.0, 0.0, 5.0);
        step(&mut roll, 3.5, 0.0, 0.0);
        step(&mut roll, 0.0, 0.0, 0.0);
        assert!(notes(&roll).is_empty());
    }

    #[test]
    fn the_oldest_notes_drop_off_a_full_roll() {
        let mut roll = make(1, true);
        for i in 0..(MAX_ROLL_NOTES + 10) {
            step(&mut roll, i as f64, 0.0, 5.0);
            step(&mut roll, i as f64 + 0.5, 0.0, 0.0);
        }
        let got = notes(&roll);
        assert_eq!(got.len(), MAX_ROLL_NOTES);
        assert_eq!(got[0].1, 10.0);
    }

    #[test]
    fn the_poll_names_the_stacks_it_sees() {
        let mut live = PianorollLive::default();
        for semitone in [-12, -8, -5] {
            live.notes.start(0, semitone, 0.0);
        }
        live.playhead = 1.0;
        let json = PianorollMeta.build_json(&live);
        assert_eq!(json["chords"], json!([[0.0, 1.0, "c3:M"]]));
        assert_eq!(json["notes"][0], json!([0, -12, 0.0, null]));
    }
}
