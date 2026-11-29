//! Names sounding notes the way mini-notation writes them: a note (`f#3`), a
//! chord symbol with its voicing (`a2:m7`, `g2:7^1`), or, for a stack no
//! symbol voices exactly, its notes joined by commas (`c3,d3,f#3`). Every
//! chord name parses back to the same notes.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::OnceLock;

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

/// Name what sounds: a stack of notes (MIDI numbers, any order, repeats
/// ignored) as a chord, a lone note as itself. `None` for silence.
pub fn name_stack(midi: &[i32]) -> Option<String> {
    let notes: Vec<i32> = midi
        .iter()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    match notes[..] {
        [] => return None,
        [note] => return Some(note_name(note)),
        _ => {}
    }
    Some(chord_symbol_for(&notes).unwrap_or_else(|| {
        notes
            .iter()
            .map(|&n| note_name(n))
            .collect::<Vec<_>>()
            .join(",")
    }))
}

/// Each of [`SYMBOLS`] with its voicing in semitones above the root, parsed
/// once.
fn shapes() -> &'static [(&'static str, Vec<i32>)] {
    static SHAPES: OnceLock<Vec<(&'static str, Vec<i32>)>> = OnceLock::new();
    SHAPES.get_or_init(|| {
        SYMBOLS
            .iter()
            .filter_map(|&symbol| {
                let parsed = chord_symbol::parse(symbol).ok()?;
                Some((
                    symbol,
                    parsed.voicing.iter().map(|&i| i32::from(i)).collect(),
                ))
            })
            .collect()
    })
}

/// The chord symbol voicing `notes` (ascending, distinct) exactly, preferring
/// fewer raised notes, then the simpler symbol.
fn chord_symbol_for(notes: &[i32]) -> Option<String> {
    let mut shape: Vec<i32> = Vec::with_capacity(notes.len());
    for raised in 0..notes.len() {
        for (symbol, voicing) in shapes().iter().filter(|(_, v)| v.len() == notes.len()) {
            shape.clear();
            shape.extend(
                voicing
                    .iter()
                    .enumerate()
                    .map(|(i, &step)| if i < raised { step + 12 } else { step }),
            );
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

/// What sounds among `notes` (start, end, MIDI), named: each stretch where
/// one or more notes sound, split wherever a note starts or ends. A note
/// struck again starts a new stretch even when the stack is unchanged.
pub fn chord_spans(notes: &[(f64, f64, i32)]) -> Vec<ChordSpan> {
    // Each note starts (+1) and ends (-1) its pitch's count; an end sorts
    // before a start at the same time, though both apply before the stretch
    // that follows.
    let mut events: Vec<(f64, i32, i32)> = notes
        .iter()
        .filter(|&&(start, end, _)| start.is_finite() && end.is_finite() && end > start)
        .flat_map(|&(start, end, midi)| [(start, 1, midi), (end, -1, midi)])
        .collect();
    events.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    let mut counts: BTreeMap<i32, i32> = BTreeMap::new();
    let mut names: HashMap<Vec<i32>, Option<String>> = HashMap::new();
    let mut spans: Vec<ChordSpan> = Vec::new();
    let mut previous: Option<Vec<i32>> = None;
    let mut i = 0;
    while i < events.len() {
        let from = events[i].0;
        let mut struck = false;
        while i < events.len() && events[i].0 == from {
            let (_, change, midi) = events[i];
            struck |= change > 0;
            let count = counts.entry(midi).or_insert(0);
            *count += change;
            if *count == 0 {
                counts.remove(&midi);
            }
            i += 1;
        }
        let Some(&(to, _, _)) = events.get(i) else {
            break;
        };
        let sounding: Vec<i32> = counts.keys().copied().collect();
        if let Some(last) = spans.last_mut()
            && last.end == from
            && !struck
            && previous.as_ref() == Some(&sounding)
        {
            last.end = to;
            continue;
        }
        let name = names
            .entry(sounding.clone())
            .or_insert_with(|| name_stack(&sounding))
            .clone();
        previous = Some(sounding);
        if let Some(name) = name {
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
    fn a_lone_note_or_unison_is_named_as_the_note() {
        assert_eq!(name_stack(&[]), None);
        assert_eq!(name_stack(&[60]).unwrap(), "c4");
        assert_eq!(name_stack(&[60, 60]).unwrap(), "c4");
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
    fn a_lone_note_between_chords_is_named_as_itself() {
        let notes = [
            (0.0, 1.0, 48),
            (0.0, 1.0, 52),
            (0.0, 1.0, 55),
            (1.0, 1.5, 57),
        ];
        let names: Vec<_> = chord_spans(&notes).into_iter().map(|s| s.name).collect();
        assert_eq!(names, vec!["c3:M", "a3"]);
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
