//! What a `_pianoroll` publishes for the editor: a copy of its bins, which
//! the main thread turns into notes and named chords on poll.

use std::any::Any;

use serde_json::{Value, json};

use modular_runtime::module_state::{ModuleLiveState, ModuleStateMeta};

use super::{Bin, MAX_ROLL_LANES, ONSET, ROLL_BINS, SOUNDING, Span};
use crate::chord_naming::chord_spans;

/// The roll as the audio thread last published it: each voice's ring of bins
/// as it stands, the newest bin holding slice `newest`.
#[derive(Clone)]
pub(super) struct PianorollLive {
    pub(super) playhead: f64,
    /// Bars each bin spans.
    pub(super) width: f64,
    pub(super) newest: i64,
    /// The recorder's clear count the rings were copied under.
    pub(super) generation: u64,
    /// One ring per voice, with room built on the main thread for every voice
    /// a roll records, so the audio thread resizes without allocating.
    pub(super) bins: Vec<[Bin; ROLL_BINS]>,
    /// Whether `trace` holds the exact pitch, a ring per voice.
    pub(super) traced: bool,
    pub(super) trace: Vec<[Span; ROLL_BINS]>,
    /// Whether the poll names notes and chords.
    pub(super) notes: bool,
}

impl Default for PianorollLive {
    fn default() -> Self {
        Self {
            playhead: f64::NAN,
            width: 0.0,
            newest: 0,
            generation: u64::MAX,
            bins: Vec::with_capacity(MAX_ROLL_LANES),
            traced: false,
            trace: Vec::with_capacity(MAX_ROLL_LANES),
            notes: true,
        }
    }
}

impl ModuleLiveState for PianorollLive {
    fn reset(&mut self) {
        self.bins.clear();
        self.trace.clear();
        self.playhead = f64::NAN;
        self.generation = u64::MAX;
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
        self.newest.saturating_sub(ROLL_BINS as i64 - 1)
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
                let span = self.trace.get(lane).map_or(Span::EMPTY, |t| t[slot]);
                (bin, span)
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
    for lane in 0..live.bins.len() {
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
    json!((f64::from(semitones) * 100.0).round() / 100.0)
}

/// `{ first, width, lanes }`: each voice's exact pitch as runs of bins that
/// hold one, `[bin, low, high, low, high, …]` from bin `bin` of the window;
/// the window's first bin starts at `first` bars and each spans `width`.
fn trace_json(live: &PianorollLive) -> Value {
    let lanes: Vec<Value> = (0..live.trace.len())
        .map(|lane| {
            let mut runs: Vec<Value> = Vec::new();
            let mut run: Vec<Value> = Vec::new();
            for (i, (_, span)) in live.window(lane).enumerate() {
                if !span.low.is_finite() || !span.high.is_finite() {
                    if !run.is_empty() {
                        runs.push(Value::Array(std::mem::take(&mut run)));
                    }
                    continue;
                }
                if run.is_empty() {
                    run.push(json!(i));
                }
                run.push(cents(span.low));
                run.push(cents(span.high));
            }
            if !run.is_empty() {
                runs.push(Value::Array(run));
            }
            Value::Array(runs)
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
        let notes = if live.notes {
            notes_of(live)
        } else {
            Vec::new()
        };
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
