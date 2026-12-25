//! A `$cycle`'s notes for the editor's piano roll, read from its baked
//! ribbon window on the main thread.

use super::seq::SeqParams;
use super::seq_value::SeqValue;
use modular_dsp_common::chord_naming::{ChordSpan, chord_spans};

/// Longest repeat, in cycles, searched for in a ribbon; a roll shows a
/// repeat this long or shorter whole.
pub const MAX_REPEAT: usize = 32;

/// Most notes a roll takes from one ribbon; a pattern with more is drawn from
/// what it plays instead.
const MAX_ROLL_NOTES: usize = 1 << 16;

/// Semitones from `c4` a roll shows, matching `_pianoroll`, so a non-pitch
/// pattern stays within a bounded key strip.
const MIN_SEMITONE: f64 = -128.0;
const MAX_SEMITONE: f64 = 127.0;

/// One note of a pattern, in the pattern's own cycles.
#[derive(Debug, Clone, PartialEq)]
pub struct PatternNote {
    pub start: f64,
    pub end: f64,
    /// Semitones from `c4`, to the nearest key.
    pub semitone: f64,
}

/// What a piano roll draws of a pattern: the notes of one period, which
/// repeats from the ribbon's offset for as long as the ribbon runs.
#[derive(Debug, Clone, PartialEq)]
pub struct PatternRoll {
    /// The ribbon `[offset, length]` the clock folds into.
    pub ribbon: (f64, f64),
    /// How long the stretch is that repeats: the shortest repeat that fills
    /// the ribbon a whole number of times, or the ribbon itself.
    pub period: f64,
    /// The notes starting in the first period.
    pub notes: Vec<PatternNote>,
    pub chords: Vec<ChordSpan>,
}

/// A cycle's notes as a comparable key: starts and ends relative to the
/// cycle, in millionths, with their pitch.
type CycleKey = Vec<(i64, i64, i64)>;

fn micro(x: f64) -> i64 {
    (x * 1e6).round() as i64
}

/// The roll of a `$cycle`'s pattern, or `None` when its ribbon holds more
/// notes than a roll takes.
pub fn pattern_roll(params: &SeqParams) -> Option<PatternRoll> {
    let (offset, length) = params.ribbon();
    let end = offset + length;
    let by_cycle: Vec<Vec<PatternNote>> = params
        .pattern()
        .cached_haps()
        .iter()
        .map(|storage| {
            storage
                .haps
                .iter()
                .filter(|hap| {
                    hap.has_onset
                        && hap.whole_end > hap.whole_begin
                        && hap.part_end > offset + 1e-9
                        && hap.whole_begin < end
                })
                .filter_map(|hap| match hap.value {
                    SeqValue::Voltage { volts, .. } if volts.is_finite() => Some(PatternNote {
                        start: hap.whole_begin.max(offset),
                        end: hap.whole_end,
                        semitone: (volts * 12.0).round().clamp(MIN_SEMITONE, MAX_SEMITONE),
                    }),
                    _ => None,
                })
                .collect()
        })
        .collect();
    if by_cycle.iter().map(Vec::len).sum::<usize>() > MAX_ROLL_NOTES {
        return None;
    }
    let period = repeat_length(&by_cycle, offset, length).unwrap_or(length);
    let period_end = offset + period;
    let notes: Vec<PatternNote> = by_cycle
        .into_iter()
        .flatten()
        .filter(|n| n.start < period_end - 1e-9)
        .collect();
    // Clip each note to the period and fold any overhang back to the period's
    // start so chord spans reflect notes held across the repeat seam without
    // spilling past `period_end`.
    let mut chord_notes: Vec<(f64, f64, i32)> = Vec::with_capacity(notes.len());
    for n in &notes {
        let midi = n.semitone as i32 + 60;
        chord_notes.push((n.start, n.end.min(period_end), midi));
        if n.end > period_end + 1e-9 {
            let overhang = (n.end - period_end).min(period);
            chord_notes.push((offset, offset + overhang, midi));
        }
    }
    let chords = chord_spans(&chord_notes);
    Some(PatternRoll {
        ribbon: (offset, length),
        period,
        notes,
        chords,
    })
}

/// The fewest whole cycles, at most [`MAX_REPEAT`], after which every baked
/// cycle repeats, when the ribbon starts on a cycle and holds a whole number
/// of repeats, so the repeat runs unbroken across its wrap.
fn repeat_length(by_cycle: &[Vec<PatternNote>], offset: f64, length: f64) -> Option<f64> {
    let cycles = length as usize;
    if offset.fract() != 0.0 || length.fract() != 0.0 || by_cycle.len() < cycles {
        return None;
    }
    let keys: Vec<CycleKey> = by_cycle[..cycles]
        .iter()
        .enumerate()
        .map(|(i, notes)| {
            let cycle = offset + i as f64;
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
    (1..=MAX_REPEAT)
        .filter(|&period| cycles.is_multiple_of(period))
        .find(|&period| (period..cycles).all(|i| keys[i] == keys[i - period]))
        .map(|period| period as f64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::get_params_deserializers;
    use serde_json::json;

    fn roll(pattern: &str, ribbon: Option<(f64, f64)>) -> Option<PatternRoll> {
        let payload = crate::seq::seq_value::ParsedPatternPayload::parse_for_test(pattern);
        let mut params = json!({ "pattern": serde_json::to_value(&payload).unwrap() });
        if let Some((offset, length)) = ribbon {
            params["ribbon"] = json!([offset, length]);
        }
        let cached = get_params_deserializers()["$cycle"](params).unwrap();
        let params = cached.params.into_any().downcast::<SeqParams>().unwrap();
        pattern_roll(&params)
    }

    #[test]
    fn a_bar_long_pattern_repeats_every_bar() {
        let got = roll("c3 e3 g3 c4", None).unwrap();
        assert_eq!(got.period, 1.0);
        assert_eq!(got.notes.len(), 4);
        assert_eq!(got.notes[1].start, 0.25);
        assert_eq!(got.notes[1].semitone, -8.0);
    }

    #[test]
    fn alternation_repeats_over_all_its_bars() {
        let got = roll("<c3 e3 g3 b3>", None).unwrap();
        assert_eq!(got.period, 4.0);
        assert_eq!(got.notes.len(), 4);
    }

    #[test]
    fn chords_are_named_across_the_period() {
        let got = roll("<c3:M7 a2:m7 d3:m9 g2:7^1>", None).unwrap();
        let names: Vec<_> = got.chords.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["c3:M7", "a2:m7", "d3:m9", "g2:7^1"]);
    }

    #[test]
    fn a_short_ribbon_holds_its_shortest_repeat() {
        let got = roll("c3 e3", Some((0.0, 8.0))).unwrap();
        assert_eq!(got.period, 1.0);
        let got = roll("<c3 e3 g3>", Some((0.0, 8.0))).unwrap();
        assert_eq!(got.period, 8.0);
    }

    #[test]
    fn a_short_ribbon_is_the_period() {
        let got = roll("<c3 e3 g3 b3>", Some((1.0, 2.0))).unwrap();
        assert_eq!(got.ribbon, (1.0, 2.0));
        assert_eq!(got.period, 2.0);
        assert_eq!(
            got.notes.iter().map(|n| n.semitone).collect::<Vec<_>>(),
            vec![-8.0, -5.0]
        );
    }

    #[test]
    fn rests_are_not_notes() {
        let got = roll("c3 ~ e3 ~", None).unwrap();
        assert_eq!(got.notes.len(), 2);
    }

    #[test]
    fn notes_sit_on_keys() {
        let got = roll("100hz", None).unwrap();
        assert_eq!(got.notes[0].semitone, got.notes[0].semitone.round());
    }

    #[test]
    fn a_pattern_that_never_repeats_returns_its_whole_ribbon() {
        let got = roll("c3*4?", None).unwrap();
        assert_eq!(got.period, 1024.0);
        assert!(got.notes.iter().any(|n| n.start >= 1000.0));
    }

    #[test]
    fn a_change_late_in_the_ribbon_is_not_lost() {
        let got = roll("<c3!300 e3>", None).unwrap();
        assert_eq!(got.period, 1024.0);
        assert!(got.notes.iter().any(|n| n.semitone == -8.0));
    }

    #[test]
    fn a_repeat_that_does_not_fill_the_ribbon_is_the_ribbon() {
        // Three cycles do not divide 1024, so the ribbon wraps mid-repeat.
        let got = roll("<c3 e3 g3>", None).unwrap();
        assert_eq!(got.period, 1024.0);
        let got = roll("<c3 e3 g3>", Some((0.0, 48.0))).unwrap();
        assert_eq!(got.period, 3.0);
    }

    #[test]
    fn a_ribbon_with_too_many_notes_has_no_roll() {
        assert_eq!(roll("c3*128", Some((0.0, 1024.0))), None);
    }

    #[test]
    fn extreme_voltages_are_clamped_to_key_bounds() {
        let got = roll("-10000 1000000000", None).unwrap();
        assert_eq!(
            got.notes.iter().map(|n| n.semitone).collect::<Vec<_>>(),
            vec![MIN_SEMITONE, MAX_SEMITONE]
        );
    }

    #[test]
    fn chords_include_notes_held_across_the_period_wrap() {
        // `e3` starts at 1.0 and holds to 2.0 across the 1.5-cycle ribbon seam,
        // overlapping `c3` on [0, 0.5] of the next repeat.
        let got = roll("<c3 e3>", Some((0.0, 1.5))).unwrap();
        assert_eq!(got.period, 1.5);
        let spans: Vec<(f64, f64, &str)> = got
            .chords
            .iter()
            .map(|c| (c.start, c.end, c.name.as_str()))
            .collect();
        assert_eq!(
            spans,
            vec![(0.0, 0.5, "c3,e3"), (0.5, 1.0, "c3"), (1.0, 1.5, "e3")]
        );
    }

    #[test]
    fn fractional_ribbon_offset_keeps_notes_sounding_into_the_ribbon() {
        let got = roll("c3", Some((0.5, 0.5))).unwrap();
        assert_eq!(got.notes.len(), 1);
        assert_eq!(got.notes[0].start, 0.5);
        assert_eq!(got.notes[0].end, 1.0);
        assert_eq!(got.notes[0].semitone, -12.0);
        assert_eq!(got.chords.len(), 1);
        assert_eq!(got.chords[0].name, "c3");
    }

    #[test]
    fn rounding_at_period_end_does_not_emit_phantom_overhang_chords() {
        // 0.1 + 0.7 rounds slightly below 0.8 in f64 while the 4th note ends at 0.8.
        let got = roll("c3 e3 g3 a3 b3", Some((0.1, 0.7))).unwrap();
        assert!(
            got.chords.iter().all(|c| c.end - c.start > 1e-6),
            "unexpected tiny chord span: {:?}",
            got.chords
        );
        assert_eq!(got.chords[0].name, "c3");
    }

    #[test]
    fn rounding_at_ribbon_offset_does_not_emit_phantom_sliver_notes() {
        // 0.1 + 0.7 rounds slightly below 0.8 in f64 where the 4th note (`a3`) ends.
        let got = roll("c3 e3 g3 a3 b3", Some((0.1 + 0.7, 0.2))).unwrap();
        assert!(
            got.notes.iter().all(|n| n.end - n.start > 1e-6),
            "unexpected tiny note: {:?}",
            got.notes
        );
        assert_eq!(got.chords.len(), 1);
        assert_eq!(got.chords[0].name, "b3");
    }
}
