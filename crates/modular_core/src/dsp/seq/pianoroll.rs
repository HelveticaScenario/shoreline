//! A `$cycle`'s notes for the editor's piano roll, read from its baked
//! ribbon window on the main thread.

use super::seq::SeqParams;
use super::seq_value::SeqValue;
use crate::dsp::utilities::chord_naming::{ChordSpan, chord_spans, midi_of_volts};

/// Longest loop, in cycles, a roll shows whole.
pub const MAX_ROLL_LOOP: f64 = 32.0;

/// Most cycles searched for a repeat.
const MAX_SEARCHED_CYCLES: usize = 256;

/// Most notes returned for a pattern that does not repeat; the roll pages
/// through the baked window up to the cycle where they run out.
const MAX_ROLL_NOTES: usize = 16_384;

/// One note of a pattern, in the pattern's own cycles.
#[derive(Debug, Clone, PartialEq)]
pub struct PatternNote {
    pub start: f64,
    pub end: f64,
    /// Semitones from `c4`.
    pub semitone: f64,
}

/// What a piano roll draws of a pattern.
#[derive(Debug, Clone, PartialEq)]
pub struct PatternRoll {
    /// Where the pattern's notes start repeating, in cycles: the ribbon's
    /// offset, or the first cycle of a found repeat.
    pub loop_start: f64,
    /// How long the stretch is that repeats, when it is short enough to show
    /// whole.
    pub loop_length: Option<f64>,
    /// The ribbon `[offset, length]` the clock folds into.
    pub ribbon: (f64, f64),
    /// The notes of one loop, or of the baked window when nothing repeats.
    pub notes: Vec<PatternNote>,
    pub chords: Vec<ChordSpan>,
}

/// A cycle's notes as a comparable key: starts and ends relative to the
/// cycle, in millionths, with their pitch.
type CycleKey = Vec<(i64, i64, i64)>;

fn micro(x: f64) -> i64 {
    (x * 1e6).round() as i64
}

/// The roll of a `$cycle`'s pattern.
pub fn pattern_roll(params: &SeqParams) -> PatternRoll {
    let (offset, length) = params.ribbon();
    let base = offset.floor();
    let cached = params.pattern().cached_haps();

    let mut by_cycle: Vec<Vec<PatternNote>> = Vec::with_capacity(cached.len());
    for storage in cached {
        by_cycle.push(
            storage
                .haps
                .iter()
                .filter(|hap| hap.has_onset && hap.whole_end > hap.whole_begin)
                .filter_map(|hap| match hap.value {
                    SeqValue::Voltage { volts, .. } => Some(PatternNote {
                        start: hap.whole_begin,
                        end: hap.whole_end,
                        semitone: volts * 12.0,
                    }),
                    SeqValue::Rest => None,
                })
                .collect(),
        );
    }

    let (loop_start, loop_length) = if length <= MAX_ROLL_LOOP {
        (offset, Some(length))
    } else {
        let searched = &by_cycle[..by_cycle.len().min(MAX_SEARCHED_CYCLES)];
        (base, repeat_length(searched, base))
    };
    let notes: Vec<PatternNote> = match loop_length {
        Some(length) => by_cycle
            .into_iter()
            .flatten()
            .filter(|n| n.start >= loop_start - 1e-9 && n.start < loop_start + length - 1e-9)
            .collect(),
        None => {
            let mut notes = Vec::new();
            for cycle in by_cycle {
                if notes.len() + cycle.len() > MAX_ROLL_NOTES {
                    break;
                }
                notes.extend(cycle);
            }
            notes
        }
    };
    let chords = chord_spans(
        &notes
            .iter()
            .map(|n| (n.start, n.end, midi_of_volts(n.semitone / 12.0)))
            .collect::<Vec<_>>(),
    );
    PatternRoll {
        loop_start,
        loop_length,
        ribbon: (offset, length),
        notes,
        chords,
    }
}

/// The fewest whole cycles after which every searched cycle repeats, if
/// that is at most [`MAX_ROLL_LOOP`] and has been seen at least twice.
fn repeat_length(by_cycle: &[Vec<PatternNote>], base: f64) -> Option<f64> {
    let keys: Vec<CycleKey> = by_cycle
        .iter()
        .enumerate()
        .map(|(i, notes)| {
            let cycle = base + i as f64;
            let mut key: CycleKey = notes
                .iter()
                .map(|n| {
                    (
                        micro(n.start - cycle),
                        micro(n.end - cycle),
                        micro(n.semitone),
                    )
                })
                .collect();
            key.sort_unstable();
            key
        })
        .collect();
    (1..=MAX_ROLL_LOOP as usize)
        .filter(|&period| keys.len() >= period * 2)
        .find(|&period| (period..keys.len()).all(|i| keys[i] == keys[i - period]))
        .map(|period| period as f64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dsp::get_params_deserializers;
    use serde_json::json;

    fn roll(pattern: &str, ribbon: Option<(f64, f64)>) -> PatternRoll {
        let payload = crate::dsp::seq::seq_value::ParsedPatternPayload::parse_for_test(pattern);
        let mut params = json!({ "pattern": serde_json::to_value(&payload).unwrap() });
        if let Some((offset, length)) = ribbon {
            params["ribbon"] = json!([offset, length]);
        }
        let cached = get_params_deserializers()["$cycle"](params).unwrap();
        let params = cached.params.into_any().downcast::<SeqParams>().unwrap();
        pattern_roll(&params)
    }

    #[test]
    fn a_bar_long_pattern_loops_every_bar() {
        let got = roll("c3 e3 g3 c4", None);
        assert_eq!(got.loop_length, Some(1.0));
        assert_eq!(got.notes.len(), 4);
        assert_eq!(got.notes[1].start, 0.25);
        assert_eq!(got.notes[1].semitone, -8.0);
    }

    #[test]
    fn alternation_loops_over_all_its_bars() {
        let got = roll("<c3 e3 g3 b3>", None);
        assert_eq!(got.loop_length, Some(4.0));
        assert_eq!(got.notes.len(), 4);
    }

    #[test]
    fn chords_are_named_across_the_loop() {
        let got = roll("<c3:M7 a2:m7 d3:m9 g2:7^1>", None);
        let names: Vec<_> = got.chords.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["c3:M7", "a2:m7", "d3:m9", "g2:7^1"]);
    }

    #[test]
    fn a_short_ribbon_is_the_loop() {
        let got = roll("<c3 e3 g3 b3>", Some((1.0, 2.0)));
        assert_eq!(got.loop_start, 1.0);
        assert_eq!(got.loop_length, Some(2.0));
        assert_eq!(
            got.notes.iter().map(|n| n.semitone).collect::<Vec<_>>(),
            vec![-8.0, -5.0]
        );
    }

    #[test]
    fn rests_are_not_notes() {
        let got = roll("c3 ~ e3 ~", None);
        assert_eq!(got.notes.len(), 2);
    }

    #[test]
    fn a_pattern_that_never_repeats_returns_its_whole_window() {
        let got = roll("c3*4?", None);
        assert_eq!(got.loop_length, None);
        assert!(got.notes.iter().any(|n| n.start >= 1000.0));
    }
}
