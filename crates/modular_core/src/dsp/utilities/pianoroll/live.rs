//! What a `_pianoroll` publishes for the editor: a copy of its bins, which
//! the main thread turns into notes and named chords on poll.

use std::any::Any;

use serde_json::{Value, json};

use crate::module_state::{ModuleLiveState, ModuleStateMeta};

use super::{Bin, MAX_ROLL_LANES, ONSET, ROLL_BINS, SOUNDING, Span};
use crate::dsp::utilities::chord_naming::chord_spans;

/// The roll as the audio thread last published it: each voice's ring of bins
/// as it stands, the newest bin holding slice `newest`.
#[derive(Clone)]
pub struct PianorollLive {
    pub(super) lanes: usize,
    pub(super) playhead: f64,
    /// Bars each bin spans.
    pub(super) width: f64,
    pub(super) newest: i64,
    /// Built on the main thread with room for every voice.
    pub(super) bins: Box<[[Bin; ROLL_BINS]; MAX_ROLL_LANES]>,
    /// Whether `trace` holds the exact pitch.
    pub(super) traced: bool,
    pub(super) trace: Box<[[Span; ROLL_BINS]; MAX_ROLL_LANES]>,
}

impl Default for PianorollLive {
    fn default() -> Self {
        Self {
            lanes: 0,
            playhead: f64::NAN,
            width: 0.0,
            newest: 0,
            bins: Box::new([[Bin::EMPTY; ROLL_BINS]; MAX_ROLL_LANES]),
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

impl PianorollLive {
    /// The slice the oldest bin in the window holds.
    fn first(&self) -> i64 {
        self.newest - (ROLL_BINS as i64 - 1)
    }

    /// The ring slot holding slice `index`.
    fn slot(index: i64) -> usize {
        index.rem_euclid(ROLL_BINS as i64) as usize
    }

    /// Lane `lane`'s bins and exact pitch, oldest first; a bin still holding
    /// an older slice reads as empty.
    fn window(&self, lane: usize) -> impl Iterator<Item = (Bin, Span)> + '_ {
        let first = self.first();
        (0..ROLL_BINS as i64).map(move |i| {
            let index = first + i;
            let slot = Self::slot(index);
            let bin = self.bins[lane][slot];
            if bin.index == index {
                (bin, self.trace[lane][slot])
            } else {
                (Bin::EMPTY, Span::EMPTY)
            }
        })
    }
}

/// A note read back from the bins: lane, semitone, start, and end (`None`
/// while it still sounds), in bars.
type BinnedNote = (usize, i16, f64, Option<f64>);

/// Turn each voice's bins into notes: a note starts where a bin marks an
/// onset or a voice starts sounding, and ends where the voice falls silent
/// or the next note starts.
fn notes_of(live: &PianorollLive) -> Vec<BinnedNote> {
    let mut notes = Vec::new();
    let first = live.first();
    let time = |i: usize| (first + i as i64) as f64 * live.width;
    for lane in 0..live.lanes {
        let mut open: Option<(i16, f64)> = None;
        for (i, (bin, _)) in live.window(lane).enumerate() {
            let sounding = bin.flags & SOUNDING != 0;
            let onset = bin.flags & ONSET != 0;
            if let Some((semitone, start)) = open
                && (!sounding || onset)
            {
                notes.push((lane, semitone, start, Some(time(i))));
                open = None;
            }
            if sounding && open.is_none() {
                open = Some((bin.semitone, time(i)));
            }
        }
        if let Some((semitone, start)) = open {
            notes.push((lane, semitone, start, None));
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
    let lanes: Vec<Value> = (0..live.lanes)
        .map(|lane| {
            Value::Array(
                live.window(lane)
                    .flat_map(|(_, span)| [cents(span.low), cents(span.high)])
                    .collect(),
            )
        })
        .collect();
    json!({
        "first": live.first() as f64 * live.width,
        "width": live.width,
        "lanes": lanes,
    })
}

pub(super) struct PianorollMeta;

impl ModuleStateMeta for PianorollMeta {
    /// `{ playhead, notes: [[lane, semitone, start, end | null]], chords:
    /// [[start, end, name]], trace? }`, times in bars; a note still sounding
    /// has a null end and its chord runs to the playhead.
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
            .map(|&(_, semitone, start, end)| {
                (
                    start,
                    end.unwrap_or(live.playhead),
                    i32::from(semitone) + 60,
                )
            })
            .collect();
        let chords: Vec<Value> = chord_spans(&spans)
            .into_iter()
            .map(|c| json!([c.start, c.end, c.name]))
            .collect();
        let notes: Vec<Value> = notes
            .into_iter()
            .map(|(lane, semitone, start, end)| json!([lane, semitone, start, end]))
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
