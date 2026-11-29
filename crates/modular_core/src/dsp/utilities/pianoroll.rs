//! `_pianoroll`: records the notes a pitch signal plays, for the editor's
//! piano roll. Each voice keeps a fixed row of bins across the last `history`
//! bars, one per slice of the bar clock, so what it holds is bounded however
//! fast the signal moves. The main thread turns the bins into notes and names
//! the stacks on poll.

use std::any::Any;

use deserr::Deserr;
use schemars::JsonSchema;
use serde_json::{Value, json};

use crate::dsp::utils::{GATE_HIGH_VOLTAGE, SchmittTrigger};
use crate::module_docs::{DocExample, ModuleDocs};
use crate::module_state::{ModuleLiveState, ModuleStateMeta};
use crate::poly::{LaneSum, PolySignal};
use crate::reference_category::ReferenceCategory;

use super::chord_naming::{chord_spans, midi_of_volts};

/// Bins across a roll's history: about one per pixel of a wide editor.
pub const ROLL_BINS: usize = 1024;

/// Voices a roll records; any past these are left out.
pub const MAX_ROLL_LANES: usize = 16;

/// Without a gate, how far in semitones the pitch must move from the note it
/// sounds before a new note starts. Over half a semitone, so a pitch sitting
/// between two notes does not flicker between them.
const NEW_NOTE_DISTANCE: f64 = 0.6;

/// Shortest history, in bars, so a bin always has a width.
const MIN_HISTORY: f64 = 1.0 / 64.0;

fn default_history() -> f64 {
    8.0
}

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
    #[input("velocity each note starts with; unset, every note is full velocity", type = control, range = (0.0, 5.0))]
    #[deserr(default)]
    velocity: Option<PolySignal>,
    #[input(
        "position in bars; follows the global clock by default",
        type = control,
        range = (0.0, ..),
        control_range = (0.0, 1.0),
    )]
    #[default_connection(module = RootClock, port = "playhead", lane = 0)]
    #[deserr(default)]
    playhead: Option<LaneSum>,
    #[input("bars the roll looks back", range = (0.0, ..))]
    #[serde(default = "default_history")]
    #[deserr(default = default_history())]
    history: f64,
    #[input("record the exact pitch too, for the line drawn over the notes")]
    #[serde(default)]
    #[deserr(default)]
    trace: bool,
}

impl PianorollParams {
    /// Bars each bin spans.
    fn bin_width(&self) -> f64 {
        self.history.max(MIN_HISTORY) / ROLL_BINS as f64
    }
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PianorollOutputs {
    #[output("playhead", "the position notes are recorded at, in bars", type = cv, default)]
    playhead: f32,
}

/// A note sounded at some point in the bin.
const SOUNDING: u8 = 1;
/// A note started in the bin; the last one to start gives the bin its pitch.
const ONSET: u8 = 2;

/// One slice of a voice's history.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Bin {
    /// Which slice of the bar clock this is, counted from 0; a bin holding
    /// any other slice is stale and reads as empty.
    index: i64,
    /// Semitones from `c4`.
    semitone: i16,
    /// The sounding note's velocity, 0 to [`FULL_VELOCITY`].
    velocity: u8,
    flags: u8,
}

impl Bin {
    const EMPTY: Self = Self {
        index: i64::MIN,
        semitone: 0,
        velocity: 0,
        flags: 0,
    };
}

/// A velocity of 5 V.
const FULL_VELOCITY: u8 = u8::MAX;

/// `volts` of velocity, 0–5 V, as a bin holds it.
fn quantize_velocity(volts: f32) -> u8 {
    (volts / GATE_HIGH_VOLTAGE * f32::from(FULL_VELOCITY))
        .round()
        .clamp(0.0, f32::from(FULL_VELOCITY)) as u8
}

/// The lowest and highest exact pitch in a bin, in semitones from `c4`;
/// NaN when the bin has none.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Span {
    low: f32,
    high: f32,
}

impl Span {
    const EMPTY: Self = Self {
        low: f32::NAN,
        high: f32::NAN,
    };

    fn include(&mut self, semitones: f32) {
        if self.low.is_nan() || semitones < self.low {
            self.low = semitones;
        }
        if self.high.is_nan() || semitones > self.high {
            self.high = semitones;
        }
    }
}

struct PianorollLane {
    gate: SchmittTrigger,
    /// The semitone and velocity of the note the voice is sounding.
    open: Option<(i16, u8)>,
    /// A ring of bins indexed by slice modulo [`ROLL_BINS`]. Boxed and built
    /// on the main thread, so the audio thread never allocates.
    bins: Box<[Bin; ROLL_BINS]>,
    /// The exact pitch through each bin, slot for slot with `bins`, when the
    /// roll traces it.
    trace: Box<[Span; ROLL_BINS]>,
}

impl Default for PianorollLane {
    fn default() -> Self {
        Self {
            gate: SchmittTrigger::default(),
            open: None,
            bins: Box::new([Bin::EMPTY; ROLL_BINS]),
            trace: Box::new([Span::EMPTY; ROLL_BINS]),
        }
    }
}

impl PianorollLane {
    fn clear(&mut self) {
        self.open = None;
        self.bins.fill(Bin::EMPTY);
        self.trace.fill(Span::EMPTY);
    }
}

struct PianorollState {
    playhead: f64,
    /// The slice the last sample landed in; `i64::MIN` before the first.
    index: i64,
    /// The history the bins were laid out for; another one moves every slice.
    history: f64,
}

impl Default for PianorollState {
    fn default() -> Self {
        Self {
            playhead: f64::NAN,
            index: i64::MIN,
            history: f64::NAN,
        }
    }
}

impl PianorollState {
    fn clear(&mut self, lanes: &mut [PianorollLane]) {
        self.index = i64::MIN;
        for lane in lanes {
            lane.clear();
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
    patch_update,
)]
pub struct Pianoroll {
    outputs: PianorollOutputs,
    params: PianorollParams,
    state: PianorollState,
    lane_state: Box<[PianorollLane]>,
}

impl Pianoroll {
    fn lanes(&self) -> usize {
        self.lane_count()
            .min(self.lane_state.len())
            .min(MAX_ROLL_LANES)
    }

    fn update(&mut self, _sample_rate: f32) {
        let now = self
            .params
            .playhead
            .as_ref()
            .map_or(0.0, LaneSum::get_value_f64);
        // The clock started over: what came before no longer lines up.
        if now < self.state.playhead {
            self.state.clear(&mut self.lane_state);
        }
        self.state.playhead = now;
        self.outputs.playhead = now as f32;

        let index = (now / self.params.bin_width()).floor() as i64;
        // Slices the playhead skipped since the last sample, at most a
        // window's worth; a held note sounds through them.
        let skipped = if self.state.index == i64::MIN {
            index..index
        } else {
            (self.state.index + 1).max(index - ROLL_BINS as i64 + 1)..index
        };
        self.state.index = index;
        let lanes = self.lanes();
        for (voice, lane) in self.lane_state.iter_mut().take(lanes).enumerate() {
            for held in skipped.clone() {
                let slot = held.rem_euclid(ROLL_BINS as i64) as usize;
                lane.trace[slot] = Span::EMPTY;
                if let Some((semitone, velocity)) = lane.open {
                    lane.bins[slot] = Bin {
                        index: held,
                        semitone,
                        velocity,
                        flags: SOUNDING,
                    };
                }
            }
            let semitones = self.params.pitch.get_value_f64(voice) * 12.0;
            let sounding = match &self.params.gate {
                Some(gate) => lane.gate.process_with_edge(gate.get_value(voice)).0,
                None => true,
            };
            let started = match lane.open {
                Some(_) if !sounding => {
                    lane.open = None;
                    false
                }
                Some((open, _)) if (semitones - f64::from(open)).abs() <= NEW_NOTE_DISTANCE => {
                    false
                }
                _ if sounding => {
                    let velocity = self
                        .params
                        .velocity
                        .as_ref()
                        .map_or(FULL_VELOCITY, |v| quantize_velocity(v.get_value(voice)));
                    lane.open = Some((semitones.round().clamp(-128.0, 127.0) as i16, velocity));
                    true
                }
                _ => false,
            };
            let slot = index.rem_euclid(ROLL_BINS as i64) as usize;
            let bin = &mut lane.bins[slot];
            if bin.index != index {
                *bin = Bin {
                    index,
                    ..Bin::EMPTY
                };
                lane.trace[slot] = Span::EMPTY;
            }
            if self.params.trace {
                lane.trace[slot].include(semitones as f32);
            }
            if let Some((semitone, velocity)) = lane.open {
                if started || bin.flags & SOUNDING == 0 {
                    bin.semitone = semitone;
                    bin.velocity = velocity;
                }
                bin.flags |= SOUNDING | if started { ONSET } else { 0 };
            }
        }
    }
}

impl crate::types::PatchUpdateHandler for Pianoroll {
    /// Another history gives every bin another slice of the clock.
    fn on_patch_update(&mut self) {
        if self.params.history != self.state.history {
            self.state.clear(&mut self.lane_state);
            self.state.history = self.params.history;
        }
    }
}

impl crate::types::StatefulModule for Pianoroll {
    /// Publish each voice's bins oldest first, ending at the playhead's.
    fn write_module_state(&self, out: &mut dyn ModuleLiveState) {
        let Some(out) = out.as_any_mut().downcast_mut::<PianorollLive>() else {
            return;
        };
        let width = self.params.bin_width();
        let newest = (self.state.playhead / width).floor() as i64;
        let first = newest - (ROLL_BINS as i64 - 1);
        out.lanes = self.lanes();
        out.playhead = self.state.playhead;
        out.width = width;
        out.first = first;
        out.traced = self.params.trace;
        for ((lane, row), spans) in self
            .lane_state
            .iter()
            .zip(out.bins.iter_mut())
            .zip(out.trace.iter_mut())
            .take(out.lanes)
        {
            for (i, (slot, span)) in row.iter_mut().zip(spans.iter_mut()).enumerate() {
                let index = first + i as i64;
                let at = index.rem_euclid(ROLL_BINS as i64) as usize;
                let bin = lane.bins[at];
                *span = if bin.index == index && out.traced {
                    lane.trace[at]
                } else {
                    Span::EMPTY
                };
                *slot = if bin.index == index {
                    LiveBin {
                        semitone: bin.semitone,
                        velocity: bin.velocity,
                        flags: bin.flags,
                    }
                } else {
                    LiveBin::EMPTY
                };
            }
        }
    }
}

message_handlers!(impl Pianoroll {});

#[derive(Clone, Copy, Debug, PartialEq)]
struct LiveBin {
    semitone: i16,
    velocity: u8,
    flags: u8,
}

impl LiveBin {
    const EMPTY: Self = Self {
        semitone: 0,
        velocity: 0,
        flags: 0,
    };
}

/// The roll as the audio thread last published it: each voice's bins, oldest
/// first, the first one starting at `first * width` bars.
#[derive(Clone)]
pub struct PianorollLive {
    lanes: usize,
    playhead: f64,
    width: f64,
    first: i64,
    /// Built on the main thread with room for every voice.
    bins: Box<[[LiveBin; ROLL_BINS]; MAX_ROLL_LANES]>,
    /// Whether the roll traces the exact pitch into `trace`.
    traced: bool,
    trace: Box<[[Span; ROLL_BINS]; MAX_ROLL_LANES]>,
}

impl Default for PianorollLive {
    fn default() -> Self {
        Self {
            lanes: 0,
            playhead: f64::NAN,
            width: 0.0,
            first: 0,
            bins: Box::new([[LiveBin::EMPTY; ROLL_BINS]; MAX_ROLL_LANES]),
            traced: false,
            trace: Box::new([[Span::EMPTY; ROLL_BINS]; MAX_ROLL_LANES]),
        }
    }
}

impl ModuleLiveState for PianorollLive {
    fn reset(&mut self) {
        self.lanes = 0;
        self.playhead = f64::NAN;
    }

    fn clone_box(&self) -> Box<dyn ModuleLiveState> {
        Box::new(self.clone())
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    fn as_any_mut(&mut self) -> &mut dyn Any {
        self
    }
}

/// A note read back from the bins: lane, semitone, start, end (`None` while
/// it still sounds) in bars, and velocity from 0 to 1.
type BinnedNote = (usize, i16, f64, Option<f64>, f64);

/// Turn each voice's bins into notes: a note starts where a bin marks an
/// onset or a voice starts sounding, and ends where the voice falls silent
/// or the next note starts.
fn notes_of(live: &PianorollLive) -> Vec<BinnedNote> {
    let mut notes = Vec::new();
    let time = |i: usize| (live.first + i as i64) as f64 * live.width;
    for (lane, row) in live.bins.iter().take(live.lanes).enumerate() {
        let mut open: Option<(i16, f64, f64)> = None;
        for (i, bin) in row.iter().enumerate() {
            let sounding = bin.flags & SOUNDING != 0;
            let onset = bin.flags & ONSET != 0;
            if let Some((semitone, start, velocity)) = open
                && (!sounding || onset)
            {
                notes.push((lane, semitone, start, Some(time(i)), velocity));
                open = None;
            }
            if sounding && open.is_none() {
                let velocity = f64::from(bin.velocity) / f64::from(FULL_VELOCITY);
                open = Some((bin.semitone, time(i), velocity));
            }
        }
        if let Some((semitone, start, velocity)) = open {
            notes.push((lane, semitone, start, None, velocity));
        }
    }
    notes.sort_by(|a, b| a.2.total_cmp(&b.2));
    notes
}

/// Hundredths of a semitone, the finest a trace is drawn at.
fn cents(semitones: f32) -> Value {
    if semitones.is_nan() {
        Value::Null
    } else {
        json!((f64::from(semitones) * 100.0).round() / 100.0)
    }
}

/// `{ first, width, lanes: [[low, high, …]] }`: each voice's lowest and
/// highest pitch per bin, oldest first, null where it has none; the first
/// bin starts at `first` bars and each spans `width`.
fn trace_json(live: &PianorollLive) -> Value {
    let lanes: Vec<Value> = live
        .trace
        .iter()
        .take(live.lanes)
        .map(|spans| {
            Value::Array(
                spans
                    .iter()
                    .flat_map(|span| [cents(span.low), cents(span.high)])
                    .collect(),
            )
        })
        .collect();
    json!({
        "first": live.first as f64 * live.width,
        "width": live.width,
        "lanes": lanes,
    })
}

struct PianorollMeta;

impl ModuleStateMeta for PianorollMeta {
    /// `{ playhead, notes: [[lane, semitone, start, end | null, velocity]], chords:
    /// [[start, end, name]] }`, times in bars; a note still sounding has a
    /// null end and its stack runs to the playhead.
    fn build_json(&self, live: &dyn ModuleLiveState) -> Value {
        let Some(live) = live.as_any().downcast_ref::<PianorollLive>() else {
            return Value::Null;
        };
        if !live.playhead.is_finite() {
            return json!({ "playhead": null, "notes": [], "chords": [] });
        }
        let notes = notes_of(live);
        let spans: Vec<(f64, f64, i32)> = notes
            .iter()
            .map(|&(_, semitone, start, end, _)| {
                let end = end.unwrap_or(live.playhead);
                (start, end, midi_of_volts(f64::from(semitone) / 12.0))
            })
            .collect();
        let chords: Vec<Value> = chord_spans(&spans)
            .into_iter()
            .map(|c| json!([c.start, c.end, c.name]))
            .collect();
        let notes: Vec<Value> = notes
            .into_iter()
            .map(|(lane, semitone, start, end, velocity)| {
                json!([lane, semitone, start, end, velocity])
            })
            .collect();
        let mut json = json!({
            "playhead": live.playhead,
            "notes": notes,
            "chords": chords,
        });
        if live.traced {
            json["trace"] = trace_json(live);
        }
        json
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
    use crate::types::{OutputStruct, PatchUpdateHandler, Signal, StatefulModule};

    /// A history whose bins are a sixteenth of a bar wide, so bars land on
    /// bin edges.
    const HISTORY: f64 = ROLL_BINS as f64 / 16.0;

    fn make(lanes: usize, gated: bool) -> Pianoroll {
        let mut outputs = PianorollOutputs::default();
        outputs.set_all_lanes(lanes);
        let mut roll = Pianoroll {
            params: PianorollParams {
                pitch: PolySignal::mono(Signal::Volts(0.0)),
                gate: gated.then(|| PolySignal::mono(Signal::Volts(0.0))),
                velocity: None,
                playhead: Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(0.0)))),
                history: HISTORY,
                trace: false,
            },
            outputs,
            state: PianorollState::default(),
            lane_state: (0..lanes).map(|_| PianorollLane::default()).collect(),
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        };
        roll.on_patch_update();
        roll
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

    fn published(roll: &Pianoroll) -> Value {
        let mut live = PianorollLive::default();
        roll.write_module_state(&mut live);
        PianorollMeta.build_json(&live)
    }

    fn notes(roll: &Pianoroll) -> Vec<(i64, f64, Option<f64>)> {
        let json = published(roll);
        json["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| {
                (
                    n[1].as_i64().unwrap(),
                    n[2].as_f64().unwrap(),
                    n[3].as_f64(),
                )
            })
            .collect()
    }

    #[test]
    fn a_gate_starts_and_ends_each_note() {
        let mut roll = make(1, true);
        step(&mut roll, 0.0, 0.0, 5.0);
        step(&mut roll, 0.25, 0.0, 0.0);
        step(&mut roll, 0.5, 0.0, 5.0);
        step(&mut roll, 0.75, 0.0, 0.0);
        step(&mut roll, 1.0, 0.0, 0.0);
        assert_eq!(
            notes(&roll),
            vec![(0, 0.0, Some(0.25)), (0, 0.5, Some(0.75))]
        );
    }

    #[test]
    fn a_repeated_note_keeps_its_gap_however_short() {
        let mut roll = make(1, true);
        step(&mut roll, 0.0, 0.0, 5.0);
        step(&mut roll, 0.4, 0.0, 5.0);
        // A dip far shorter than a bin, inside the bin starting at 0.5.
        step(&mut roll, 0.5, 0.0, 0.0);
        step(&mut roll, 0.5001, 0.0, 5.0);
        step(&mut roll, 0.9, 0.0, 5.0);
        let got = notes(&roll);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0], (0, 0.0, Some(0.5)));
        assert_eq!((got[1].0, got[1].1), (0, 0.5));
    }

    #[test]
    fn each_note_keeps_the_velocity_it_started_with() {
        let mut roll = make(1, true);
        roll.params.velocity = Some(PolySignal::mono(Signal::Volts(1.25)));
        step(&mut roll, 0.0, 0.0, 5.0);
        roll.params.velocity = Some(PolySignal::mono(Signal::Volts(5.0)));
        step(&mut roll, 0.25, 0.0, 5.0);
        step(&mut roll, 0.5, 0.0, 0.0);
        step(&mut roll, 0.75, 0.0, 5.0);
        let velocities: Vec<f64> = published(&roll)["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n[4].as_f64().unwrap())
            .collect();
        assert_eq!(
            velocities,
            vec![f64::from(quantize_velocity(1.25)) / 255.0, 1.0]
        );
    }

    #[test]
    fn a_trace_keeps_each_bins_lowest_and_highest_pitch() {
        let mut roll = make(1, false);
        roll.params.trace = true;
        // A pitch wavering inside the first bin, then holding in the next.
        for (bar, semis) in [(0.0, 0.0), (0.01, 0.3), (0.02, -0.2), (0.0625, 1.0)] {
            step(&mut roll, bar, semis / 12.0, 0.0);
        }
        let trace = &published(&roll)["trace"];
        let row = trace["lanes"][0].as_array().unwrap();
        let newest = row.len() - 2;
        assert_eq!(
            row[newest - 2..],
            [json!(-0.2), json!(0.3), json!(1.0), json!(1.0)]
        );
        assert_eq!(row[0], Value::Null);
        assert_eq!(trace["width"], json!(1.0 / 16.0));
    }

    #[test]
    fn without_a_trace_the_poll_sends_none() {
        let mut roll = make(1, false);
        step(&mut roll, 0.0, 0.0, 0.0);
        assert_eq!(published(&roll).get("trace"), None);
    }

    #[test]
    fn without_a_gate_a_note_starts_when_the_pitch_moves() {
        let mut roll = make(1, false);
        step(&mut roll, 0.0, 0.0, 0.0);
        step(&mut roll, 0.25, 0.0, 0.0);
        step(&mut roll, 0.5, 2.0 / 12.0, 0.0);
        assert_eq!(notes(&roll), vec![(0, 0.0, Some(0.5)), (2, 0.5, None)]);
    }

    #[test]
    fn a_pitch_between_two_notes_does_not_flicker() {
        let mut roll = make(1, false);
        for (i, semis) in [0.0, 0.55, 0.45, 0.58, 0.42].into_iter().enumerate() {
            step(&mut roll, i as f64 * 0.25, semis / 12.0, 0.0);
        }
        assert_eq!(notes(&roll).len(), 1);
    }

    #[test]
    fn an_audio_rate_pitch_stays_within_the_bins() {
        let mut roll = make(1, false);
        for i in 0..200_000 {
            let semis = (i % 24) as f32 - 12.0;
            step(&mut roll, i as f64 * 1e-4, semis / 12.0, 0.0);
        }
        assert!(notes(&roll).len() <= ROLL_BINS);
    }

    #[test]
    fn notes_older_than_the_history_drop_off() {
        let mut roll = make(1, true);
        step(&mut roll, 0.0, 0.0, 5.0);
        step(&mut roll, 1.0, 0.0, 0.0);
        step(&mut roll, HISTORY + 2.0, 0.0, 0.0);
        assert!(notes(&roll).is_empty());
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
    fn the_poll_names_the_stacks_it_sees() {
        let mut roll = make(3, true);
        for bar in [0.0, 0.5, 1.0] {
            roll.params.pitch = PolySignal::poly(&[
                Signal::Volts(-1.0),
                Signal::Volts(-8.0 / 12.0),
                Signal::Volts(-5.0 / 12.0),
            ]);
            roll.params.gate = Some(PolySignal::mono(Signal::Volts(5.0)));
            roll.params.playhead = Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(bar))));
            roll.update(48_000.0);
        }
        let json = published(&roll);
        assert_eq!(json["chords"], json!([[0.0, 1.0, "c3:M"]]));
        assert_eq!(json["notes"].as_array().unwrap().len(), 3);
    }
}
