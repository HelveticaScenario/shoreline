//! Structure-imposing combinators: `struct` and `beat`.
//!
//! Both take their event timing from somewhere other than the source
//! pattern — a boolean pattern for `struct`, computed cycle divisions for
//! `beat` — and sample the source pattern's values at those times.

use bumpalo::Bump;
use bumpalo::collections::Vec as BumpVec;

use super::{
    ArenaHap, ArenaHapContext, Fraction, Pattern, State, TimeSpan, constructors::pure,
    constructors::silence,
};

/// A rhythm's steps.
impl Pattern<bool> {
    /// One step per onset. Where several on steps start together, only the
    /// shortest is left, carrying the source spans of them all, and an off
    /// step that starts with an on step is dropped.
    pub fn merge_onsets(&self) -> Pattern<bool> {
        let pat = self.clone();
        let mut result = Pattern::new_into(
            move |state: &State, bump: &Bump, out: &mut BumpVec<'_, ArenaHap<'_, bool>>| {
                let mut steps: BumpVec<'_, ArenaHap<'_, bool>> = BumpVec::new_in(bump);
                pat.query_into(state, bump, &mut steps);
                steps.sort_by(|a, b| {
                    let onsets = onset(a).cmp(onset(b));
                    onsets.then_with(|| a.part.begin.cmp(&b.part.begin))
                });
                for together in steps.chunk_by(|a, b| onset(a) == onset(b)) {
                    // What an onset before the queried span leaves depends on
                    // every step that starts there, so they are looked up.
                    let mut earlier: BumpVec<'_, ArenaHap<'_, bool>> = BumpVec::new_in(bump);
                    if *onset(&together[0]) < state.span.begin {
                        let whole = together[0].whole_or_part();
                        // Any span from the onset holds every step that
                        // starts there. One no longer than the queried span
                        // costs no more than the query itself.
                        let asked = &whole.begin + &(&state.span.end - &state.span.begin);
                        let end = whole.end.min_of(&whole.begin.next_sam()).min_of(&asked);
                        let start = State::new(TimeSpan::new(whole.begin.clone(), end));
                        pat.query_into(&start, bump, &mut earlier);
                        earlier.retain(|step| onset(step) == onset(&together[0]));
                    }
                    merge_steps(together, &earlier, bump, out);
                }
            },
        );
        result.steps = self.steps.clone();
        result
    }
}

fn onset<'a>(step: &'a ArenaHap<'_, bool>) -> &'a Fraction {
    &step.whole_or_part().begin
}

/// Push what `together`, steps with one onset in the order of their parts,
/// leave once merged. `earlier` holds the steps with that onset that a query
/// starting after it misses.
///
/// Only a step whose part reaches its onset plays. The others are the rest of
/// such a step, and go where it goes, or are what a change of speed leaves of
/// a step that never started, and stay.
fn merge_steps<'b>(
    together: &[ArenaHap<'b, bool>],
    earlier: &[ArenaHap<'b, bool>],
    bump: &'b Bump,
    out: &mut BumpVec<'b, ArenaHap<'b, bool>>,
) {
    let started = || together.iter().chain(earlier).filter(|s| s.has_onset());
    let merged = started()
        .filter(|step| step.value)
        .map(|step| (&step.whole_or_part().end, step.context))
        .reduce(|(shortest, all), (end, next)| {
            let all = ArenaHapContext::combine_in(all, next, bump);
            (shortest.min(end), all)
        });
    let same = |a: &ArenaHap<'b, bool>, b: &ArenaHap<'b, bool>| {
        a.value == b.value && a.whole_or_part().end == b.whole_or_part().end
    };
    let first = out.len();
    for step in together {
        let context = match merged {
            Some((end, all)) if step.value && step.whole_or_part().end == *end => all,
            Some(_) if started().any(|s| same(s, step)) => continue,
            _ => step.context,
        };
        // A double adds only the time that the steps before it leave.
        let mut part = step.part.clone();
        if let Some(kept) = out[first..].iter().rfind(|kept| same(kept, step)) {
            if part.end <= kept.part.end {
                continue;
            }
            part.begin = part.begin.max(kept.part.end.clone());
        }
        out.push(ArenaHap {
            whole: step.whole.clone(),
            part,
            value: step.value,
            context,
        });
    }
}

impl<T: Clone + Send + Sync + 'static> Pattern<T> {
    /// Strudel's `struct` (`keepif` with `out` alignment): timing comes from
    /// `bool_pat`, values are sampled from `self`. Truthy slots emit the
    /// sampled value with the boolean hap's span; falsy slots emit `rest`
    /// so the pattern always produces a hap when queried.
    pub fn struct_with_rest(&self, bool_pat: &Pattern<bool>, rest: T) -> Pattern<T> {
        self.app_right(
            bool_pat,
            move |val, is_true| {
                if *is_true { val.clone() } else { rest.clone() }
            },
        )
    }

    /// [`Self::struct_with_rest`] for a type with no rest value: falsy slots
    /// emit no hap.
    pub fn struct_with_gaps(&self, bool_pat: &Pattern<bool>) -> Pattern<T> {
        self.app_right(&bool_pat.filter(|is_true| *is_true), |val, _| val.clone())
    }

    /// Strudel's `beat`: for each `(t, div)` pair, place the sampled source
    /// value in the beat slot `[t/div, (t+1)/div)` of every cycle, with
    /// silence elsewhere. `t` wraps modulo `div` and may be fractional. Slots
    /// not fully inside the cycle are silent: a negative `t` — unless an exact
    /// multiple of `div`, which lands on beat 0 — and a fractional `t` within
    /// `1` of the cycle end produce no onset. A non-positive `div` yields silence
    /// (like `fast(0)`).
    pub fn beat_with(&self, t_pat: Pattern<Fraction>, div_pat: Pattern<Fraction>) -> Pattern<T> {
        let src = self.clone();
        t_pat.inner_join(move |t| {
            let src = src.clone();
            let t = t.clone();
            div_pat.clone().inner_join(move |div| {
                let zero = Fraction::from_integer(0);
                if div.is_zero() || *div < zero {
                    return silence();
                }
                // t mod div preserving t's sign: the
                // euclidean remainder lands in [0, div); a negative t with a
                // nonzero remainder shifts down into (-div, 0).
                let mut t_mod = &t - &((&t / div).floor() * div.clone());
                if t < zero && !t_mod.is_zero() {
                    t_mod = &t_mod - div;
                }
                let b = &t_mod / div;
                let e = &(&t_mod + Fraction::from_integer(1)) / div;
                if b < zero || e > Fraction::from_integer(1) {
                    return silence();
                }
                let src = src.clone();
                src.inner_join(move |x| {
                    Pattern::new_compress(pure(x.clone()), b.clone(), e.clone())
                })
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::combinators::{fastcat, stack};
    use crate::mini::{convert, parse_ast};

    fn bool_pat(source: &str) -> Pattern<bool> {
        convert::<bool>(&parse_ast(source).unwrap()).unwrap()
    }

    /// Each step of `pat` in `[begin, end)`: its whole, its part and its value.
    fn steps_in(pat: &Pattern<bool>, begin: Fraction, end: Fraction) -> Vec<[Fraction; 4]> {
        pat.query_arc(begin, end)
            .into_iter()
            .filter(|hap| hap.value)
            .map(|hap| {
                let whole = hap.whole.unwrap();
                [whole.begin, whole.end, hap.part.begin, hap.part.end]
            })
            .collect()
    }

    #[test]
    fn merge_onsets_keeps_the_shortest_step_of_each_onset() {
        let layered = bool_pat("x*2, ~ x, x*4").merge_onsets();
        let quarters: Vec<[Fraction; 4]> = (0..4)
            .map(|i| [frac(i, 4), frac(i + 1, 4), frac(i, 4), frac(i + 1, 4)])
            .collect();
        assert_eq!(steps_in(&layered, frac(0, 1), frac(1, 1)), quarters);
    }

    #[test]
    fn merge_onsets_leaves_steps_apart_alone() {
        for source in [
            "x ~ x x",
            "x(3,8)",
            "x, ~ x",
            "~",
            "<x ~> x",
            // The end of a step that never starts, beside one that does and
            // beside an off step.
            "x/3 x",
            "x/2, ~ x",
            "x*[0 1], 0",
        ] {
            let plain = bool_pat(source);
            for cycle in 0..2 {
                let (begin, end) = (frac(cycle, 1), frac(cycle + 1, 1));
                assert_eq!(
                    steps_in(&plain.merge_onsets(), begin.clone(), end.clone()),
                    steps_in(&plain, begin, end),
                    "{source}"
                );
            }
        }
    }

    #[test]
    fn merge_onsets_answers_alike_however_it_is_asked() {
        // A step of two cycles and one of half a cycle start together, and
        // the long one is still going in the second cycle.
        let long = bool_pat("x").slow(pure(frac(2, 1)));
        let merged = stack(vec![long.clone(), bool_pat("x ~"), long.clone()]).merge_onsets();
        let half = [frac(0, 1), frac(1, 2), frac(0, 1), frac(1, 2)];
        assert_eq!(steps_in(&merged, frac(0, 1), frac(1, 1)), [half]);
        assert!(steps_in(&merged, frac(1, 2), frac(1, 1)).is_empty());
        assert!(steps_in(&merged, frac(3, 4), frac(3, 4)).is_empty());
        assert_eq!(
            steps_in(&merged, frac(1, 1), frac(2, 1)),
            [[frac(1, 1), frac(3, 2), frac(1, 1), frac(3, 2)]]
        );

        let doubled = stack(vec![long.clone(), long.clone()]).merge_onsets();
        for (begin, end) in [(0, 1), (1, 2), (0, 2)] {
            let (begin, end) = (frac(begin, 1), frac(end, 1));
            assert_eq!(
                steps_in(&doubled, begin.clone(), end.clone()),
                steps_in(&long, begin, end)
            );
        }
    }

    #[test]
    fn merge_onsets_asks_for_no_more_than_it_is_asked() {
        let rhythm = bool_pat("x*64, x");
        let longest = Arc::new(Mutex::new(frac(0, 1)));
        let asked = Arc::clone(&longest);
        let watched = Pattern::new_into(
            move |state: &State, bump: &Bump, out: &mut BumpVec<'_, ArenaHap<'_, bool>>| {
                let mut longest = asked.lock().unwrap();
                *longest = (&state.span.end - &state.span.begin).max(longest.clone());
                rhythm.query_into(state, bump, out);
            },
        );
        let merged = watched.merge_onsets();
        for i in 0..64 {
            merged.query_arc(frac(i, 64), frac(i + 1, 64));
        }
        assert_eq!(*longest.lock().unwrap(), frac(1, 64));
    }

    /// The steps that play in the first `cycles` cycles, as whole begins and
    /// ends, asked for in spans of `1 / slices` of a cycle.
    fn played(pat: &Pattern<bool>, cycles: i64, slices: i64) -> Vec<(Fraction, Fraction)> {
        (0..cycles * slices)
            .flat_map(|i| pat.query_arc(frac(i, slices), frac(i + 1, slices)))
            .filter(|hap| hap.value && hap.has_onset())
            .map(|hap| hap.whole.unwrap())
            .map(|whole| (whole.begin, whole.end))
            .collect()
    }

    #[test]
    fn merge_onsets_plays_each_onset_once_at_its_shortest() {
        for source in [
            "x*[1 2 4]",
            "x*[1 2 2 2]",
            "x*4*[1 2 4]",
            "x, x*[0 2@3]",
            "x, x*[1 2 4], x*3",
            "x*[4 1], x*[1 4]",
            "[x x]/3, x*2",
            "x/[2 3], x*[3 1]",
            "x(3,8), x(5,8), x*[2 3]",
            "x@3 x, 0*4, ~ x",
            "x?*8, x*4, [x|~]*3",
            "<x x*2 [x, x*3]>, x/2",
        ] {
            let plain = bool_pat(source);
            let mut shortest = BTreeMap::new();
            for (begin, end) in played(&plain, 6, 1) {
                let kept = shortest.entry(begin).or_insert_with(|| end.clone());
                *kept = end.min(kept.clone());
            }
            let expected: Vec<_> = shortest.into_iter().collect();
            assert!(!expected.is_empty(), "{source}");
            for slices in [1, 2, 3, 8] {
                let mut merged = played(&plain.merge_onsets(), 6, slices);
                merged.sort();
                assert_eq!(merged, expected, "{source} in {slices}");
            }
        }
    }

    type Span = (Fraction, Fraction);

    /// The time each on step of `pat` sounds in the first 6 cycles, by its
    /// whole, asked for in spans of `1 / slices` of a cycle. Parts that touch
    /// or overlap are joined, and `true` says that some overlapped.
    fn covered(pat: &Pattern<bool>, slices: i64) -> (BTreeMap<Span, Vec<Span>>, bool) {
        let mut covered: BTreeMap<Span, Vec<Span>> = BTreeMap::new();
        for i in 0..6 * slices {
            for hap in pat.query_arc(frac(i, slices), frac(i + 1, slices)) {
                if hap.value {
                    let whole = hap.whole.unwrap();
                    let parts = covered.entry((whole.begin, whole.end)).or_default();
                    parts.push((hap.part.begin, hap.part.end));
                }
            }
        }
        let mut overlapped = false;
        for parts in covered.values_mut() {
            parts.sort();
            parts.dedup_by(|next, last| {
                overlapped |= next.0 < last.1;
                let joins = next.0 <= last.1;
                if joins {
                    last.1 = last.1.clone().max(next.1.clone());
                }
                joins
            });
        }
        (covered, overlapped)
    }

    #[test]
    fn merge_onsets_keeps_all_the_time_a_step_sounds() {
        for source in [
            "x*[1 0], x",
            "x, x*[1 0]",
            "x*[1 0 1], x*[0 1], x",
            "[x, x, x]*[1 2 4]",
            "x/[2 3], x/[2 3]",
            "x*[1 2 4], x*[2 1], x",
            "x/2, x*[1 2]/2, ~",
        ] {
            let (plain, _) = covered(&bool_pat(source), 1);
            for slices in [1, 2, 3, 8] {
                let (merged, overlapped) = covered(&bool_pat(source).merge_onsets(), slices);
                assert!(!overlapped, "{source} in {slices}");
                for (whole, parts) in merged {
                    assert_eq!(parts, plain[&whole], "{source} in {slices}");
                }
            }
        }
    }

    fn frac(n: i64, d: i64) -> Fraction {
        Fraction::new(n, d)
    }

    #[test]
    fn struct_takes_timing_from_bool_pattern() {
        let src = fastcat(vec![pure("c"), pure("e")]);
        let pat = src.struct_with_rest(&bool_pat("x ~ x x"), "REST");
        let haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));

        assert_eq!(haps.len(), 4);
        let expected = [
            ("c", frac(0, 1), frac(1, 4)),
            ("REST", frac(1, 4), frac(1, 2)),
            ("e", frac(1, 2), frac(3, 4)),
            ("e", frac(3, 4), frac(1, 1)),
        ];
        for (hap, (value, begin, end)) in haps.iter().zip(expected) {
            assert_eq!(hap.value, value);
            let whole = hap.whole.as_ref().unwrap();
            assert_eq!(whole.begin, begin);
            assert_eq!(whole.end, end);
        }
    }

    #[test]
    fn struct_zero_and_rest_slots_both_produce_rest() {
        let pat = pure("c").struct_with_rest(&bool_pat("1 0 ~ 1"), "REST");
        let values: Vec<_> = pat
            .query_arc(Fraction::from_integer(0), Fraction::from_integer(1))
            .into_iter()
            .map(|h| h.value)
            .collect();
        assert_eq!(values, vec!["c", "REST", "REST", "c"]);
    }

    #[test]
    fn struct_bool_pattern_alternates_per_cycle() {
        let src = fastcat(vec![pure("c"), pure("e"), pure("g")]);
        let pat = src.struct_with_rest(&bool_pat("x ~ <x ~>"), "REST");

        let cycle0: Vec<_> = pat
            .query_arc(Fraction::from_integer(0), Fraction::from_integer(1))
            .into_iter()
            .map(|h| h.value)
            .collect();
        assert_eq!(cycle0, vec!["c", "REST", "g"]);

        let cycle1: Vec<_> = pat
            .query_arc(Fraction::from_integer(1), Fraction::from_integer(2))
            .into_iter()
            .map(|h| h.value)
            .collect();
        assert_eq!(cycle1, vec!["c", "REST", "REST"]);
    }

    #[test]
    fn beat_places_onsets_at_listed_divisions() {
        let t_pat = stack(vec![
            pure(Fraction::from_integer(0)),
            pure(Fraction::from_integer(7)),
            pure(Fraction::from_integer(10)),
        ]);
        let pat = pure("c").beat_with(t_pat, pure(Fraction::from_integer(16)));
        let mut haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        haps.sort_by(|a, b| a.part.begin.cmp(&b.part.begin));

        assert_eq!(haps.len(), 3);
        let expected = [
            (frac(0, 16), frac(1, 16)),
            (frac(7, 16), frac(8, 16)),
            (frac(10, 16), frac(11, 16)),
        ];
        for (hap, (begin, end)) in haps.iter().zip(expected) {
            assert_eq!(hap.value, "c");
            assert!(hap.has_onset());
            let whole = hap.whole.as_ref().unwrap();
            assert_eq!(whole.begin, begin);
            assert_eq!(whole.end, end);
            assert_eq!(hap.part.begin, begin);
            assert_eq!(hap.part.end, end);
        }
    }

    #[test]
    fn beat_wraps_t_modulo_div() {
        let pat = pure("c").beat_with(
            pure(Fraction::from_integer(17)),
            pure(Fraction::from_integer(16)),
        );
        let haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert_eq!(haps.len(), 1);
        let whole = haps[0].whole.as_ref().unwrap();
        assert_eq!(whole.begin, frac(1, 16));
        assert_eq!(whole.end, frac(2, 16));
    }

    #[test]
    fn beat_accepts_fractional_t() {
        let pat = pure("c").beat_with(pure(frac(1, 2)), pure(Fraction::from_integer(4)));
        let haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert_eq!(haps.len(), 1);
        let whole = haps[0].whole.as_ref().unwrap();
        assert_eq!(whole.begin, frac(1, 8));
        assert_eq!(whole.end, frac(3, 8));
    }

    #[test]
    fn beat_non_positive_div_is_silence() {
        for div in [Fraction::from_integer(0), Fraction::from_integer(-4)] {
            let pat = pure("c").beat_with(pure(Fraction::from_integer(0)), pure(div));
            let haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
            assert!(haps.is_empty());
        }
    }

    #[test]
    fn beat_negative_t_is_silence_unless_multiple_of_div() {
        // Strudel's sign-preserving mod puts a negative t's slot before the
        // cycle start, and the _compress guard silences it.
        for t in [-1i64, -7, -17] {
            let pat = pure("c").beat_with(
                pure(Fraction::from_integer(t)),
                pure(Fraction::from_integer(16)),
            );
            let haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
            assert!(haps.is_empty(), "beat({t}, 16) should be silent");
        }
        // An exact negative multiple of div has remainder 0 → beat 0 fires.
        let pat = pure("c").beat_with(
            pure(Fraction::from_integer(-16)),
            pure(Fraction::from_integer(16)),
        );
        let haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert_eq!(haps.len(), 1);
        let whole = haps[0].whole.as_ref().unwrap();
        assert_eq!(whole.begin, frac(0, 16));
        assert_eq!(whole.end, frac(1, 16));
    }

    #[test]
    fn beat_fractional_slot_past_cycle_end_is_silence() {
        // t = 15.5, div = 16: the slot would end at 16.5/16 > 1, so the
        // _compress guard silences it rather than clipping.
        let pat = pure("c").beat_with(pure(frac(31, 2)), pure(Fraction::from_integer(16)));
        let haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert!(haps.is_empty());
        // A fractional slot fully inside the cycle still fires.
        let pat = pure("c").beat_with(pure(frac(29, 2)), pure(Fraction::from_integer(16)));
        let haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert_eq!(haps.len(), 1);
        assert_eq!(haps[0].whole.as_ref().unwrap().begin, frac(29, 32));
    }

    #[test]
    fn beat_patterned_div_changes_grid_per_cycle() {
        let div_pat = convert::<f64>(&parse_ast("<16 8>").unwrap())
            .unwrap()
            .fmap(|v| Fraction::from(*v));
        let pat = pure("c").beat_with(pure(Fraction::from_integer(0)), div_pat);

        let cycle0 = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert_eq!(cycle0.len(), 1);
        assert_eq!(cycle0[0].whole.as_ref().unwrap().end, frac(1, 16));

        let cycle1 = pat.query_arc(Fraction::from_integer(1), Fraction::from_integer(2));
        assert_eq!(cycle1.len(), 1);
        assert_eq!(
            cycle1[0].whole.as_ref().unwrap().end,
            &Fraction::from_integer(1) + frac(1, 8)
        );
    }

    #[test]
    fn beat_fragments_slot_across_source_hap_boundary() {
        // The beat slot [1/3, 2/3) straddles the source boundary at 1/2, so
        // the join emits one fragment per source hap: both keep the whole
        // slot as their whole, but only the first fragment carries the onset.
        let src = fastcat(vec![pure("c"), pure("e")]);
        let pat = src.beat_with(
            pure(Fraction::from_integer(1)),
            pure(Fraction::from_integer(3)),
        );
        let mut haps = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        haps.sort_by(|a, b| a.part.begin.cmp(&b.part.begin));

        assert_eq!(haps.len(), 2);
        for hap in &haps {
            let whole = hap.whole.as_ref().unwrap();
            assert_eq!(whole.begin, frac(1, 3));
            assert_eq!(whole.end, frac(2, 3));
        }
        assert_eq!(haps[0].value, "c");
        assert!(haps[0].has_onset());
        assert_eq!(haps[0].part.end, frac(1, 2));
        assert_eq!(haps[1].value, "e");
        assert!(!haps[1].has_onset());
        assert_eq!(haps[1].part.begin, frac(1, 2));
    }

    fn t_pat(source: &str) -> Pattern<Fraction> {
        convert::<f64>(&parse_ast(source).unwrap())
            .unwrap()
            .fmap(|v| Fraction::from(*v))
    }

    /// Query one integer cycle and return each onset's beat index within
    /// that cycle, as `part.begin` scaled by `div`.
    fn onset_beats(pat: &Pattern<&'static str>, cycle: i64, div: i64) -> Vec<Fraction> {
        let mut haps = pat.query_arc(
            Fraction::from_integer(cycle),
            Fraction::from_integer(cycle + 1),
        );
        haps.sort_by(|a, b| a.part.begin.cmp(&b.part.begin));
        haps.iter()
            .filter(|h| h.has_onset())
            .map(|h| (&h.part.begin - &Fraction::from_integer(cycle)) * Fraction::from_integer(div))
            .collect()
    }

    fn beats(values: &[i64]) -> Vec<Fraction> {
        values.iter().map(|v| Fraction::from_integer(*v)).collect()
    }

    #[test]
    fn beat_alternating_t_voice_changes_per_cycle() {
        // "0,2,<4 6>": the slowcat voice alternates its beat per cycle while
        // the other stack voices stay put.
        let pat = pure("c").beat_with(t_pat("0,2,<4 6>"), pure(Fraction::from_integer(16)));
        assert_eq!(onset_beats(&pat, 0, 16), beats(&[0, 2, 4]));
        assert_eq!(onset_beats(&pat, 1, 16), beats(&[0, 2, 6]));
        assert_eq!(onset_beats(&pat, 2, 16), beats(&[0, 2, 4]));
    }

    #[test]
    fn beat_comma_inside_angle_brackets_stacks_voices() {
        // "<4,6>" is a stack of alternation voices — both fire every cycle
        // (matching Strudel's mini-notation, where alternation needs spaces).
        let pat = pure("c").beat_with(t_pat("0,2,<4,6>"), pure(Fraction::from_integer(16)));
        assert_eq!(onset_beats(&pat, 0, 16), beats(&[0, 2, 4, 6]));
        assert_eq!(onset_beats(&pat, 1, 16), beats(&[0, 2, 4, 6]));
    }

    #[test]
    fn beat_nested_alternation_in_t() {
        // "0,<2 <4 6>>": the inner alternation advances only on the cycles
        // the outer one selects it, giving the period-4 sequence 2,4,2,6.
        let pat = pure("c").beat_with(t_pat("0,<2 <4 6>>"), pure(Fraction::from_integer(16)));
        assert_eq!(onset_beats(&pat, 0, 16), beats(&[0, 2]));
        assert_eq!(onset_beats(&pat, 1, 16), beats(&[0, 4]));
        assert_eq!(onset_beats(&pat, 2, 16), beats(&[0, 2]));
        assert_eq!(onset_beats(&pat, 3, 16), beats(&[0, 6]));
    }
}
