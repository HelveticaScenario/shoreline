//! Chord names for `root[name]` chord specs: any chord symbol a pattern takes
//! after a colon (`M7`, `m9`, `7b9`), and the longer spellings written in
//! brackets (`maj7`, `Δ`, `ø`), each the symbol it spells.

use arrayvec::ArrayVec;

use super::chord_symbol;
use crate::PORT_MAX_LANES;

/// Spellings a chord spec takes beside the chord symbols, with the symbol
/// each spells.
const ALIASES: &[(&str, &str)] = &[
    ("maj", "M"),
    ("major", "M"),
    ("min", "m"),
    ("minor", "m"),
    ("°", "dim"),
    ("+", "aug"),
    ("dom7", "7"),
    ("maj7", "M7"),
    ("Δ", "M7"),
    ("Δ7", "M7"),
    ("min7", "m7"),
    ("mMaj7", "mM7"),
    ("°7", "dim7"),
    ("ø", "h7"),
    ("ø7", "h7"),
    ("+7", "aug7"),
    ("maj7#5", "M7#5"),
    ("maj9", "M9"),
    ("maj11", "M11"),
    ("maj13", "M13"),
];

/// A chord's voicing (semitones from the root, ascending) by name. Names are
/// case-sensitive because `M` and `m` name different chords. A symbol with
/// an inversion or just intonation is no name: a spec writes those its own
/// way.
pub fn lookup(name: &str) -> Option<ArrayVec<i8, PORT_MAX_LANES>> {
    let symbol = ALIASES
        .iter()
        .find(|(alias, _)| *alias == name)
        .map_or(name, |(_, symbol)| symbol);
    chord_symbol::parse(symbol)
        .ok()
        .filter(|chord| chord.inversion == 0 && !chord.just)
        .map(|chord| chord.voicing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_alias_spells_a_symbol() {
        for (alias, symbol) in ALIASES {
            assert!(chord_symbol::parse(symbol).is_ok(), "{alias}: {symbol}");
            assert_eq!(lookup(alias), lookup(symbol), "{alias}");
        }
    }

    #[test]
    fn aliases_are_unique() {
        for (i, (a, _)) in ALIASES.iter().enumerate() {
            assert!(
                ALIASES[i + 1..].iter().all(|(b, _)| a != b),
                "duplicate chord name {a}"
            );
        }
    }

    #[test]
    fn names_voice_as_the_symbols_do() {
        let voicing = |name: &str| lookup(name).map(|v| v.to_vec());
        assert_eq!(voicing("maj7"), Some(vec![0, 4, 7, 11]));
        assert_eq!(voicing("m7b5"), Some(vec![0, 3, 6, 10]));
        assert_eq!(voicing("7b9"), Some(vec![0, 4, 7, 10, 13]));
        assert_eq!(voicing("11"), Some(vec![0, 7, 10, 14, 17]));
    }

    #[test]
    fn major_and_minor_letters_are_case_sensitive() {
        assert_eq!(lookup("M").map(|v| v.to_vec()), Some(vec![0, 4, 7]));
        assert_eq!(lookup("m").map(|v| v.to_vec()), Some(vec![0, 3, 7]));
        assert_eq!(lookup("MAJ7"), None);
    }

    #[test]
    fn inversions_and_tunings_are_the_spec_s_own() {
        assert_eq!(lookup("M7^1"), None);
        assert_eq!(lookup("M7%"), None);
    }
}
