//! `_pianoroll`: records the notes a pitch signal plays, for the editor's
//! piano roll. Each voice keeps a fixed row of bins across the last `history`
//! bars, one per slice of the bar clock, so what it holds is bounded however
//! fast the signal moves. The main thread turns the bins into notes and names
//! what sounds on poll.
//!
//! The DSL inserts one for each `.pianoroll()` that records what plays, and
//! for a pattern's roll that traces its pitch.

mod live;
#[cfg(test)]
mod tests;

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::SchmittTrigger;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::module_state::ModuleLiveState;
use modular_runtime::poly::{LaneSum, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;

use live::PianorollLive;
pub use live::pianoroll_state_builder;

/// Bins across a roll's history: about one per pixel of a wide editor.
pub const ROLL_BINS: usize = 1024;

/// Voices a roll records; any past these are left out.
pub const MAX_ROLL_LANES: usize = 16;

/// Without a gate, how far in semitones the pitch must move from the note it
/// sounds before a new note starts. Over half a semitone, so a pitch sitting
/// between two notes does not flicker between them.
const NEW_NOTE_DISTANCE: f64 = 0.6;

/// Shortest history, in bars, so a bin always has a width.
pub const MIN_HISTORY: f64 = 1.0 / 64.0;

/// Bars a roll looks back when `history` is unset.
pub const DEFAULT_HISTORY: f64 = 8.0;

/// How far, in bars, the playhead may step back without the clock having
/// started over: clock sync and patch swaps nudge it back by less.
const REWIND_TOLERANCE: f64 = 1.0 / 16.0;

/// Largest bin index magnitude accepted, leaving wide headroom below `i64::MAX`
/// so index arithmetic (`± ROLL_BINS`, diffs) never overflows.
const MAX_SLICE_INDEX: f64 = 1e15;

fn slice_index(playhead: f64, bins_per_bar: f64) -> Option<i64> {
    let scaled = (playhead * bins_per_bar).floor();
    if scaled.is_finite() && scaled.abs() <= MAX_SLICE_INDEX {
        Some(scaled as i64)
    } else {
        None
    }
}

fn default_history() -> f64 {
    DEFAULT_HISTORY
}

fn default_true() -> bool {
    true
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
    #[input(
        "position in bars; follows the global clock by default",
        type = control,
        range = (0.0, ..),
        control_range = (0.0, 1.0),
    )]
    #[default_connection(module = RootClock, port = "playhead", lane = 0)]
    #[deserr(default)]
    playhead: Option<LaneSum>,
    #[input("bars the roll looks back", range = (0.015625, ..))]
    #[serde(default = "default_history")]
    #[deserr(default = default_history())]
    history: f64,
    #[input("record the exact pitch too, for the line drawn over the notes")]
    #[serde(default)]
    #[deserr(default)]
    trace: bool,
    #[input("publish the notes and chords; off when only the trace is drawn")]
    #[serde(default = "default_true")]
    #[deserr(default = default_true())]
    notes: bool,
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
    flags: u8,
}

impl Bin {
    const EMPTY: Self = Self {
        index: i64::MIN,
        semitone: 0,
        flags: 0,
    };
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
    /// The semitone of the note the voice is sounding.
    open: Option<i16>,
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
        self.gate = SchmittTrigger::default();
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
    /// Bins per bar, from `history`.
    bins_per_bar: f64,
    /// Active voice count at the last patch update, so a shrink-then-widen
    /// across missed polls still forces a whole copy.
    last_lanes: usize,
    /// Counts the times the bins were cleared or resized, so a publish knows
    /// to copy them whole.
    generation: u64,
}

impl Default for PianorollState {
    fn default() -> Self {
        Self {
            playhead: f64::NAN,
            index: i64::MIN,
            history: f64::NAN,
            bins_per_bar: ROLL_BINS as f64 / DEFAULT_HISTORY,
            last_lanes: 0,
            generation: 0,
        }
    }
}

impl PianorollState {
    fn clear(&mut self, lanes: &mut [PianorollLane]) {
        self.index = i64::MIN;
        self.generation += 1;
        for lane in lanes {
            lane.clear();
        }
    }
}

const PIANOROLL_DOCS: ModuleDocs = ModuleDocs {
    summary: "Notes for the piano roll",
    description: "Records the notes a pitch signal plays for the editor's piano roll. The DSL \
                  inserts one for each `.pianoroll()` that records what plays or traces its pitch.",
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
    /// The voices recorded: the pitch's, however wide the gate.
    fn lanes(&self) -> usize {
        self.params
            .pitch
            .lanes()
            .min(self.lane_state.len())
            .min(MAX_ROLL_LANES)
    }

    fn update(&mut self, _sample_rate: f32) {
        let now = self
            .params
            .playhead
            .as_ref()
            .map_or(0.0, LaneSum::get_value_f64);
        let Some(index) = slice_index(now, self.state.bins_per_bar) else {
            if self.state.index != i64::MIN {
                self.state.clear(&mut self.lane_state);
            }
            self.state.playhead = f64::NAN;
            self.outputs.playhead = f32::NAN;
            return;
        };
        // The clock started over: what came before no longer lines up.
        if self.state.playhead.is_finite() && now < self.state.playhead - REWIND_TOLERANCE {
            self.state.clear(&mut self.lane_state);
        }
        self.state.playhead = now;
        self.outputs.playhead = now as f32;
        // A small rewind inside the tolerance keeps earlier history but drops
        // slices that now lie ahead of the playhead so they cannot linger when
        // the playhead passes them again.
        let rewound = if self.state.index != i64::MIN && index < self.state.index {
            self.state.generation += 1;
            let end = self
                .state
                .index
                .min(index + ROLL_BINS as i64)
                .saturating_add(1);
            (index + 1)..end
        } else {
            index..index
        };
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
            for future in rewound.clone() {
                let slot = future.rem_euclid(ROLL_BINS as i64) as usize;
                lane.bins[slot] = Bin::EMPTY;
                lane.trace[slot] = Span::EMPTY;
            }
            for held in skipped.clone() {
                let slot = held.rem_euclid(ROLL_BINS as i64) as usize;
                lane.trace[slot] = Span::EMPTY;
                if let Some(open) = lane.open {
                    lane.bins[slot] = Bin {
                        index: held,
                        semitone: open,
                        flags: SOUNDING,
                    };
                }
            }
            let semitones = self.params.pitch.get_value_f64(voice) * 12.0;
            let gate_high = match &self.params.gate {
                Some(gate) => lane.gate.process_with_edge(gate.get_value(voice)).0,
                None => true,
            };
            // A pitch that is not a number plays no note.
            let sounding = gate_high && semitones.is_finite();
            let clamped = semitones.clamp(-128.0, 127.0);
            let started = match lane.open {
                Some(_) if !sounding => {
                    lane.open = None;
                    false
                }
                Some(open) if (clamped - f64::from(open)).abs() <= NEW_NOTE_DISTANCE => false,
                _ if sounding => {
                    lane.open = Some(clamped.round() as i16);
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
            if self.params.trace && sounding {
                let trace_semitones = semitones as f32;
                if trace_semitones.is_finite() {
                    lane.trace[slot].include(trace_semitones);
                }
            }
            if let Some(open) = lane.open {
                if started || bin.flags & SOUNDING == 0 {
                    bin.semitone = open;
                }
                bin.flags |= SOUNDING | if started { ONSET } else { 0 };
            }
        }
    }
}

impl modular_runtime::types::PatchUpdateHandler for Pianoroll {
    /// Another history gives every bin another slice of the clock; lanes
    /// currently beyond `pitch` are cleared so stale bins never resurface if
    /// `pitch` widens again later.
    fn on_patch_update(&mut self) {
        let active = self.lanes();
        if self.params.history != self.state.history {
            self.state.clear(&mut self.lane_state);
            self.state.history = self.params.history;
        } else {
            if active != self.state.last_lanes {
                self.state.generation += 1;
            }
            for lane in &mut self.lane_state[active..] {
                lane.clear();
            }
        }
        self.state.last_lanes = active;
        self.state.bins_per_bar = ROLL_BINS as f64 / self.params.history.max(MIN_HISTORY);
    }
}

impl modular_runtime::types::StatefulModule for Pianoroll {
    /// Publish each voice's ring of bins as it stands; the main thread reads
    /// them oldest first. Only the bins written since the last publish are
    /// copied, unless the rings were cleared or the clock stepped back.
    fn write_module_state(&self, out: &mut dyn ModuleLiveState) {
        let Some(out) = out.as_any_mut().downcast_mut::<PianorollLive>() else {
            return;
        };
        let Some(newest) = slice_index(self.state.playhead, self.state.bins_per_bar) else {
            out.playhead = f64::NAN;
            return;
        };
        let lanes = self.lanes();
        let traced = self.params.trace;
        let whole = out.generation != self.state.generation
            || out.bins.len() != lanes
            || out.traced != traced
            || newest < out.newest
            || newest.saturating_sub(out.newest) >= ROLL_BINS as i64;
        let since = out.newest;
        out.playhead = self.state.playhead;
        out.width = 1.0 / self.state.bins_per_bar;
        out.newest = newest;
        out.generation = self.state.generation;
        out.traced = traced;
        out.notes = self.params.notes;
        out.bins.resize(lanes, [Bin::EMPTY; ROLL_BINS]);
        out.trace
            .resize(if traced { lanes } else { 0 }, [Span::EMPTY; ROLL_BINS]);
        let slots = |index: i64| index.rem_euclid(ROLL_BINS as i64) as usize;
        for (voice, lane) in self.lane_state.iter().take(lanes).enumerate() {
            if whole {
                out.bins[voice].copy_from_slice(&lane.bins[..]);
                if traced {
                    out.trace[voice].copy_from_slice(&lane.trace[..]);
                }
                continue;
            }
            for slot in (since..=newest).map(slots) {
                out.bins[voice][slot] = lane.bins[slot];
                if traced {
                    out.trace[voice][slot] = lane.trace[slot];
                }
            }
        }
    }
}

message_handlers!(impl Pianoroll {});
