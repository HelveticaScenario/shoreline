//! Names sounding notes the way mini-notation writes them: a note (`f#3`), a
//! chord symbol with its voicing (`a2:m7`, `g2:7^1`), or, for a stack no
//! symbol voices exactly, its notes joined by commas (`c3,d3,f#3`). Every
//! chord name parses back to the same notes.

use std::collections::BTreeSet;

use super::chord_symbol;

const NOTE_NAMES: [&str; 12] = [
    "c", "c#", "d", "d#", "e", "f", "f#", "g", "g#", "a", "a#", "b",
];

/// The chord symbols a stack is matched against, simplest first: the first
/// one that voices the stack exactly names it.
const SYMBOLS: &[&str] = &[
    "M", "m", "5", "dim", "aug", "sus2", "sus4", "7", "M7", "m7", "6", "m6", "dim7", "h", "mM7",
    "aug7", "7sus4", "add9", "madd9", "9", "M9", "m9", "69", "7b5", "7b9", "7#9", "7#11", "11",
    "m11", "13", "M13", "m13",
];

/// A note's name, `midi` counting semitones with 60 as `c4`.
pub fn note_name(midi: i32) -> String {
    format!(
        "{}{}",
        NOTE_NAMES[midi.rem_euclid(12) as usize],
        midi.div_euclid(12) - 1
    )
}

/// The MIDI note nearest a V/Oct pitch (0 V is `c4`).
pub fn midi_of_volts(volts: f64) -> i32 {
    (volts * 12.0).round() as i32 + 60
}

/// Name a stack of two or more distinct notes (MIDI numbers, any order,
/// repeats ignored). `None` for fewer than two.
pub fn name_stack(midi: &[i32]) -> Option<String> {
    let notes: Vec<i32> = midi
        .iter()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    if notes.len() < 2 {
        return None;
    }
    Some(chord_symbol_for(&notes).unwrap_or_else(|| {
        notes
            .iter()
            .map(|&n| note_name(n))
            .collect::<Vec<_>>()
            .join(",")
    }))
}

/// The chord symbol voicing `notes` (ascending, distinct) exactly, preferring
/// fewer raised notes, then the simpler symbol.
fn chord_symbol_for(notes: &[i32]) -> Option<String> {
    let shapes: Vec<(&str, Vec<i32>)> = SYMBOLS
        .iter()
        .filter_map(|&symbol| {
            let parsed = chord_symbol::parse(symbol).ok()?;
            (parsed.voicing.len() == notes.len())
                .then(|| (symbol, parsed.voicing.iter().map(|&i| i as i32).collect()))
        })
        .collect();
    for raised in 0..notes.len() {
        for (symbol, voicing) in &shapes {
            let mut shape: Vec<i32> = voicing
                .iter()
                .enumerate()
                .map(|(i, &step)| if i < raised { step + 12 } else { step })
                .collect();
            shape.sort_unstable();
            let root = notes[0] - shape[0];
            if shape.iter().zip(notes).all(|(&s, &n)| root + s == n) {
                let inversion = if raised > 0 {
                    format!("^{raised}")
                } else {
                    String::new()
                };
                return Some(format!("{}:{symbol}{inversion}", note_name(root)));
            }
        }
    }
    None
}

/// A stretch of time over which the same stack sounds, named.
#[derive(Debug, Clone, PartialEq)]
pub struct ChordSpan {
    pub start: f64,
    pub end: f64,
    pub name: String,
}

/// The named stacks among `notes` (start, end, MIDI): each stretch where two
/// or more notes sound together, split wherever a note starts or ends. A note
/// struck again starts a new stretch even when the stack is unchanged.
pub fn chord_spans(notes: &[(f64, f64, i32)]) -> Vec<ChordSpan> {
    let mut edges: Vec<f64> = notes
        .iter()
        .flat_map(|&(start, end, _)| [start, end])
        .filter(|t| t.is_finite())
        .collect();
    edges.sort_by(f64::total_cmp);
    edges.dedup();
    let mut spans: Vec<ChordSpan> = Vec::new();
    let mut previous: Option<Vec<i32>> = None;
    for pair in edges.windows(2) {
        let (from, to) = (pair[0], pair[1]);
        let mut sounding: Vec<i32> = notes
            .iter()
            .filter(|&&(start, end, _)| start <= from && end >= to)
            .map(|&(_, _, midi)| midi)
            .collect();
        sounding.sort_unstable();
        sounding.dedup();
        let struck = notes.iter().any(|&(start, _, _)| start == from);
        match spans.last_mut() {
            Some(last) if last.end == from && !struck && previous.as_ref() == Some(&sounding) => {
                last.end = to;
                continue;
            }
            _ => {}
        }
        previous = Some(sounding.clone());
        if let Some(name) = name_stack(&sounding) {
            spans.push(ChordSpan {
                start: from,
                end: to,
                name,
            });
        }
    }
    spans
}

#[cfg(test)]
mod tests {
    use super::*;

    fn voiced(name: &str) -> Vec<i32> {
        let (note, symbol) = name.split_once(':').unwrap();
        let root = NOTE_NAMES
            .iter()
            .position(|n| *n == &note[..note.len() - 1])
            .unwrap() as i32
            + (note[note.len() - 1..].parse::<i32>().unwrap() + 1) * 12;
        let parsed = chord_symbol::parse(symbol).unwrap();
        let mut notes: Vec<i32> = parsed
            .voicing
            .iter()
            .enumerate()
            .map(|(i, &s)| root + s as i32 + if i < parsed.inversion { 12 } else { 0 })
            .collect();
        notes.sort_unstable();
        notes
    }

    #[test]
    fn notes_are_named_lowercase_with_sharps() {
        assert_eq!(note_name(60), "c4");
        assert_eq!(note_name(45), "a2");
        assert_eq!(note_name(54), "f#3");
        assert_eq!(note_name(-1), "b-2");
    }

    #[test]
    fn stacks_are_named_in_mini_notation() {
        assert_eq!(name_stack(&[48, 52, 55, 59]).unwrap(), "c3:M7");
        assert_eq!(name_stack(&[45, 48, 52, 55]).unwrap(), "a2:m7");
        assert_eq!(name_stack(&[50, 53, 57, 60, 64]).unwrap(), "d3:m9");
        assert_eq!(name_stack(&[47, 50, 53, 55]).unwrap(), "g2:7^1");
        assert_eq!(name_stack(&[55, 48, 52]).unwrap(), "c3:M");
        assert_eq!(name_stack(&[48, 55]).unwrap(), "c3:5");
    }

    #[test]
    fn a_stack_no_symbol_voices_lists_its_notes() {
        assert_eq!(name_stack(&[48, 50, 54]).unwrap(), "c3,d3,f#3");
        assert_eq!(name_stack(&[48, 60]).unwrap(), "c3,c4");
    }

    #[test]
    fn single_notes_and_unisons_are_not_stacks() {
        assert_eq!(name_stack(&[]), None);
        assert_eq!(name_stack(&[60]), None);
        assert_eq!(name_stack(&[60, 60]), None);
    }

    #[test]
    fn every_name_voices_the_notes_it_names() {
        for symbol in SYMBOLS {
            let len = chord_symbol::parse(symbol).unwrap().voicing.len();
            for raised in 0..len {
                for root in 40..52 {
                    let inversion = if raised > 0 {
                        format!("^{raised}")
                    } else {
                        String::new()
                    };
                    let notes = voiced(&format!("{}:{symbol}{inversion}", note_name(root)));
                    let name = name_stack(&notes).unwrap();
                    if name.contains(':') {
                        assert_eq!(voiced(&name), notes, "{name} for {symbol}{inversion}");
                    }
                }
            }
        }
    }

    #[test]
    fn spans_follow_the_stacks_that_sound() {
        let notes = [
            (0.0, 1.0, 48),
            (0.0, 1.0, 52),
            (0.0, 1.0, 55),
            (1.0, 2.0, 45),
            (1.0, 2.0, 48),
            (1.0, 2.0, 52),
            (1.0, 2.0, 55),
        ];
        let names: Vec<_> = chord_spans(&notes)
            .into_iter()
            .map(|s| (s.start, s.end, s.name))
            .collect();
        assert_eq!(
            names,
            vec![
                (0.0, 1.0, "c3:M".to_string()),
                (1.0, 2.0, "a2:m7".to_string())
            ]
        );
    }

    #[test]
    fn a_restruck_stack_starts_a_new_span() {
        let notes = [
            (0.0, 0.5, 48),
            (0.0, 0.5, 55),
            (0.5, 1.0, 48),
            (0.5, 1.0, 55),
        ];
        assert_eq!(chord_spans(&notes).len(), 2);
    }

    #[test]
    fn a_held_stack_is_one_span() {
        let notes = [(0.0, 2.0, 48), (0.0, 2.0, 55), (0.0, 2.0, 52)];
        assert_eq!(chord_spans(&notes).len(), 1);
    }
}
