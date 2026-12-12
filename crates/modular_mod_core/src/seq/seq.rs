//! Seq module - A Strudel/TidalCycles style sequencer using the new pattern system.
//!
//! This module sequences pitch values using mini notation patterns with support for:
//! - V/Oct voltage values (pre-converted from MIDI/notes at parse time)
//!
//! The sequencer queries the pattern at the current playhead position and outputs:
//! - CV: V/Oct pitch (A0 = 0V)
//! - Gate: High while note is active
//! - Trig: Short pulse at note onset

use std::cmp::Ordering;

use deserr::Deserr;
use schemars::JsonSchema;

use arrayvec::ArrayVec;

use modular_dsp_common::utils::{GATE_HIGH_VOLTAGE, TempGate, TempGateState, min_gate_samples};
use modular_runtime::{
    LaneSum,
    param_errors::ModuleParamErrors,
    poly::{LaneSumExt, PORT_MAX_LANES, PolyOutput},
};

use modular_runtime::module_docs::{DocExample, DocSection, DocTable, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;

use super::glide::{GlideRamp, GlideTracker, GlideVoice, Playhead};
use super::groove::{GrooveHold, before_first_step, fill_groove_inputs};
use super::live::{LaneUse, LiveVoice, live_lane};
use super::seq_value::{HAP_MATCH_EPS, SeqCycleHap, SeqCycleStorage, SeqPatternParam, SeqValue};

/// Cached hap copied into voice state as scalars. Voices can hold these
/// by value without keeping the cycle storage alive.
#[derive(Clone, Copy, Debug)]
struct CachedHap {
    /// Index of this hap within the owning cycle's `haps` vector.
    hap_index: u32,
    /// The baked cycle this hap belongs to, in `[offset, offset+length)`.
    cached_cycle: i64,
    /// `whole_begin` in the pattern's logical (cycle) frame. Kept for
    /// `get_state` highlight geometry; NOT used for release, since the
    /// logical frame wraps at the ribbon seam.
    whole_begin: f64,
    /// `whole_end` in the logical frame (see `whole_begin`).
    whole_end: f64,
    /// Note end in the grooved clock (`raw`) frame. Past it, the note only
    /// sounds to keep its length, and a new onset may take the voice.
    raw_end: f64,
    /// Note onset in the straight clock frame.
    straight_begin: f64,
    /// Note end in the straight clock frame. Release keys off straight time so
    /// a grooved note keeps its length, and so a note plays its full length
    /// across the ribbon wrap, where the logical frame is non-monotonic.
    straight_end: f64,
    /// Cached value for CV/rest detection.
    value: SeqValue,
}

impl CachedHap {
    fn contains(&self, straight: f64) -> bool {
        straight >= self.straight_begin && straight < self.straight_end
    }

    fn get_cv(&self) -> Option<f64> {
        match self.value {
            SeqValue::Voltage { volts, .. } => Some(volts),
            SeqValue::Rest => None,
        }
    }

    fn is_rest(&self) -> bool {
        matches!(self.value, SeqValue::Rest)
    }

    fn same_window(&self, hap: &SeqCycleHap) -> bool {
        (hap.whole_begin - self.whole_begin).abs() < HAP_MATCH_EPS
            && (hap.whole_end - self.whole_end).abs() < HAP_MATCH_EPS
    }
}

/// Per-voice state for polyphonic sequencer.
#[derive(Clone)]
struct VoiceState {
    /// Cached hap for this voice's current playhead position.
    cached_hap: Option<CachedHap>,
    /// Gate generator for this voice.
    gate: TempGate,
    /// Trigger generator for this voice.
    trigger: TempGate,
    /// Whether this voice is currently active (playing a note).
    active: bool,
}

impl Default for VoiceState {
    fn default() -> Self {
        Self {
            cached_hap: None,
            gate: TempGate::new_gate(TempGateState::Low),
            trigger: TempGate::new_gate(TempGateState::Low),
            active: false,
        }
    }
}

fn default_lanes() -> usize {
    4
}

/// Default ribbon loop length in cycles. Same memory/cost as the old
/// param cache (cycles `0..1024` baked at parse time).
const DEFAULT_RIBBON_LENGTH: f64 = 1024.0;

/// Largest ribbon loop length. The window touches `ceil(offset+length) -
/// floor(offset)` integer cycles, each baked synchronously on the main thread
/// on every pattern/ribbon edit, so it is capped.
const MAX_RIBBON_LENGTH: f64 = 8192.0;

/// Largest ribbon offset. Generous, and keeps `offset + length` exact in
/// `f64` (well under 2^53).
const MAX_RIBBON_OFFSET: f64 = 1_000_000.0;

fn default_ribbon() -> (f64, f64) {
    (0.0, DEFAULT_RIBBON_LENGTH)
}

#[params]
#[derive(Clone, Deserr, LaneCount, JsonSchema, Connect, Debug)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields, validate = seq_bake_ribbon -> ModuleParamErrors)]
pub struct SeqParams {
    #[input("the pattern to play, in mini-notation")]
    pattern: SeqPatternParam,
    #[input(
        "playhead position in cycles; follows the global clock by default",
        type = control,
        range = (0.0, ..),
        control_range = (0.0, 1.0),
    )]
    #[default_connection(module = RootClock, port = "playhead", lane = 0)]
    #[deserr(default)]
    playhead: Option<LaneSum>,
    #[input(
        "groove shift of note starts, in cycles, e.g. from `$groove`; 0 plays straight. Follows the global groove, unless you set your own `playhead`: then it plays straight until given a groove too",
        type = control,
        control_range = (-5.0, 5.0),
    )]
    #[default_connection(module = RootClock, port = "grooveOffset", lane = 0)]
    #[deserr(default)]
    groove: Option<LaneSum>,
    #[input(
        "velocity held from each note start onto the `velocity` output. Follows the global groove, unless you set your own `playhead` or `groove`: then every note is full velocity until given a velocity too",
        type = control,
        control_range = (0.0, 5.0),
    )]
    #[default_connection(module = RootClock, port = "grooveVelocity", lane = 0)]
    #[deserr(default)]
    velocity: Option<LaneSum>,
    #[input("number of voices; worked out from the pattern when unset", range = (1, 64))]
    #[deserr(default)]
    pub lanes: Option<usize>,
    #[input(
        "[offset, length] of the looped stretch of the pattern, in cycles; fractions are allowed"
    )]
    #[serde(default = "default_ribbon")]
    #[deserr(default = default_ribbon())]
    ribbon: (f64, f64),
    /// The pattern string (used for serialization)
    #[serde(skip)]
    #[deserr(skip)]
    #[schemars(skip)]
    pub pattern_source: String,
}

impl SeqParams {
    pub(crate) fn pattern(&self) -> &SeqPatternParam {
        &self.pattern
    }

    /// `[offset, length]` of the looped stretch, in cycles.
    pub(crate) fn ribbon(&self) -> (f64, f64) {
        self.ribbon
    }
}

/// Struct-level `deserr` validate hook. Runs after every field (and its
/// default) is deserialized but before lane-count derivation, so both
/// `pattern` and `ribbon` are present. Validates the ribbon bounds, then
/// bakes the pattern's haps for the loop window `[offset, offset+length)`.
fn seq_bake_ribbon(
    mut params: SeqParams,
    _location: deserr::ValuePointerRef,
) -> Result<SeqParams, ModuleParamErrors> {
    let (offset, length) = params.ribbon;
    let reject = |msg: String| {
        let mut err = ModuleParamErrors::default();
        err.add("ribbon".to_string(), msg);
        Err(err)
    };
    // Finiteness first, so ±∞ reports as non-finite rather than over-cap and
    // NaN never reaches the comparisons below (where it would silently pass).
    if !offset.is_finite() || !length.is_finite() {
        return reject("ribbon values must be finite".to_string());
    }
    if length <= 0.0 {
        return reject("ribbon loop length must be greater than 0".to_string());
    }
    if length > MAX_RIBBON_LENGTH {
        return reject(format!(
            "ribbon loop length must be {MAX_RIBBON_LENGTH} cycles or fewer"
        ));
    }
    if offset < 0.0 {
        return reject("ribbon offset must be 0 or greater".to_string());
    }
    if offset > MAX_RIBBON_OFFSET {
        return reject(format!(
            "ribbon offset must be {MAX_RIBBON_OFFSET} cycles or fewer"
        ));
    }
    if let (Some(kit), Some(lanes)) = (params.pattern.kit_lanes(), params.lanes)
        && kit != lanes
    {
        let mut err = ModuleParamErrors::default();
        err.add(
            "lanes".to_string(),
            format!("a kit of {kit} symbols plays {kit} lanes, so lanes can't be {lanes}"),
        );
        return Err(err);
    }
    fill_groove_inputs(&params.playhead, &mut params.groove, &mut params.velocity);
    params.pattern.bake(offset, length);
    if let Some(msg) = params
        .lanes
        .and_then(|lanes| params.pattern.steps_overflow_err(lanes))
    {
        let mut err = ModuleParamErrors::default();
        err.add("pattern".to_string(), msg);
        return Err(err);
    }
    if let Some(msg) = params.pattern.stacked_kit_hit_err() {
        let mut err = ModuleParamErrors::default();
        err.add("pattern".to_string(), msg);
        return Err(err);
    }
    Ok(params)
}

/// Lane count derivation for Seq.
///
/// Analyzes the baked ribbon window to determine maximum polyphony: the most
/// non-rest haps sounding at once.
///
/// This is called by TypeScript to derive lane count from params.
/// Inside Seq::update(), we read params.lanes directly (which TypeScript
/// will have already set based on this analysis, or user explicitly set).
pub fn seq_derive_lane_count(params: &SeqParams) -> usize {
    // A kit plays one lane per symbol.
    if let Some(lanes) = params.pattern.kit_lanes().or(params.lanes) {
        return lanes.clamp(1, PORT_MAX_LANES);
    }

    if params.pattern.cached_haps().is_empty() {
        return default_lanes();
    }
    params
        .pattern
        .widest_sounding()
        .map_or(1, |(_, sounding)| sounding.len().clamp(1, PORT_MAX_LANES))
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SeqOutputs {
    #[output("cv", "pitch of the current or last note", type = cv, default)]
    cv: PolyOutput,
    #[output("gate", "high while a note plays", type = gate)]
    gate: PolyOutput,
    #[output("trig", "fires at the start of each note", type = trig)]
    trig: PolyOutput,
    #[output("velocity", "velocity of the current or last note: the groove's, scaled by its `'` mark", type = cv, range = (0.0, 5.0))]
    velocity: PolyOutput,
}

const CYCLE_DOCS: ModuleDocs = ModuleDocs {
    summary: "Mini-notation pattern sequencer",
    description: "Plays a `$(...)` mini-notation pattern in time with the clock, putting out \
                  pitch, gate, trigger and velocity for every note. The pattern repeats once \
                  per bar, overlapping notes get voices of their own so stacks play as \
                  chords, and note starts follow the global groove set with `$setGroove`. \
                  A pattern used as a module plays through a `$cycle` of its own; call \
                  `$cycle` to give one other settings.",
    categories: &[ReferenceCategory::Sequencer],
    sections: &[
        DocSection {
            title: "Values",
            body: "Space-separated values share the cycle equally.",
            table: Some(DocTable {
                columns: &["Form", "Plays", "Example"],
                rows: &[
                    &[
                        "note name",
                        "that note; octave 4 when left out",
                        "`c4`, `a#3`, `eb`",
                    ],
                    &[
                        "note`:`chord",
                        "every note of a chord on that root at once",
                        "`c3:M7`, `eb:m7`",
                    ],
                    &[
                        "note`(`scale`)`",
                        "every note of a scale on that root at once",
                        "`d3(dorian)`, `c(0 2 4 7 9)`",
                    ],
                    &[
                        "number",
                        "a pitch voltage, 1 V per octave with 0 at C4",
                        "`0`, `-1`, `0.25`",
                    ],
                    &["`Nhz`", "a frequency", "`440hz`"],
                    &[
                        "`x`",
                        "a step whose pitch doesn't matter, such as a drum hit; it plays as `0`",
                        "`x ~ x x`",
                    ],
                    &[
                        "word",
                        "a hit of the kit `.kit([…])` names; see Kits",
                        "`bd sd`, `tom1`",
                    ],
                    &[
                        "value`'n`, `[…]'n`, `<…>'n`",
                        "that value or every note of the group at velocity n, from 0 to 5, scaling the groove's on `_velocity`; unmarked notes play at 5, and a note's own mark wins over its group's. It goes before any modifier. Write the pattern in a template or `\"…\"` string, since `'` ends a `'…'` one",
                        "`c4'4 e4 [g4 a4]'2*2`",
                    ],
                    &[
                        "`~` or `-`",
                        "a rest: the gate drops and the pitch holds",
                        "`c4 ~ e4 ~`",
                    ],
                ],
            }),
            examples: &[
                DocExample {
                    title: "Plucked bass line",
                    code: r#"
                        melody: $saw(seq := $`c2 ~ eb2 g2 ~ c3 bb2 g2`).lpf(
                          $perc(seq, { decay: 0.2 }).range('c3', 'c6'),
                          2,
                        )
                    "#,
                },
                DocExample {
                    title: "Accented arpeggio",
                    code: r#"
                        const mel = $`c3'5 e3'2 g3'3.5 e3'2`
                        melody: $saw(mel).amp(mel._velocity)
                    "#,
                },
            ],
        },
        DocSection {
            title: "Grouping",
            body: "Groups nest inside each other freely.",
            table: Some(DocTable {
                columns: &["Syntax", "Plays", "Example"],
                rows: &[
                    &[
                        "`[a b]`",
                        "the group squeezed into one slot",
                        "`c3 [e3 g3]`",
                    ],
                    &[
                        "`<a b>`",
                        "one element per cycle, taking turns",
                        "`<c3 f3 g3> e4`",
                    ],
                    &[
                        "`{a b, c d e}`",
                        "the parts step together at the first part's rate, so they drift against each other; `%n` sets the steps per cycle",
                        "`{c3 e3, g3 b3 d4}%8`",
                    ],
                ],
            }),
            examples: &[DocExample {
                title: "Bass that changes every bar",
                code: r#"
                    melody: $saw(seq := $`<c2 ab1 f1 g1> [~ c3] ~ c2`)
                      .lpf('c5', 1)
                      .amp($adsr(seq))
                "#,
            }],
        },
        DocSection {
            title: "Chords",
            body: "A note, a colon and a chord symbol play every note of the chord at once, \
                   each on a voice of its own. Build the symbol from the parts below, in \
                   order: `c:m7`, `g:7b9b13sus`, `f:mM7^1%`. Scale patterns don't take chords.",
            table: Some(DocTable {
                columns: &["Part", "Means", "Example"],
                rows: &[
                    &["nothing, `M`", "major", "`c:M`, `c:6`"],
                    &["`m`", "minor", "`c:m`, `c:m7`"],
                    &["`dim`", "diminished", "`c:dim`, `c:dim7`"],
                    &["`h`", "half-diminished seventh", "`c:h`, `c:h9`"],
                    &["`aug`", "augmented", "`c:aug`, `c:aug7`"],
                    &["`M` before a number", "major seventh", "`c:M7`, `c:mM7`"],
                    &[
                        "`5` `6` `69` `7` `9` `11` `13`",
                        "`7` adds the 7th, and `9`, `11` and `13` bring the extensions under them too (`c:9` is C E G B♭ D), though major and dominant `11` drops the 3rd and `13` the 11th; `5` is root and fifth, `6` adds the 6th, `69` the 6th and 9th",
                        "`c:9`, `c:m11`, `c:5`",
                    ],
                    &["`sus` `sus2` `sus4`", "suspends the third", "`c:7sus`"],
                    &[
                        "`add` and a number",
                        "adds that note",
                        "`c:add9`, `c:madd2`",
                    ],
                    &[
                        "`b` or `#` and a number",
                        "flattens or sharpens it",
                        "`c:7#11`, `c:m7b5`",
                    ],
                    &["`alt`", "altered dominant", "`c:7alt`"],
                    &[
                        "`^` and a number",
                        "raises the lowest N notes an octave",
                        "`c:M7^2`",
                    ],
                    &["`%` at the end", "just intonation", "`c:M%`"],
                ],
            }),
            examples: &[DocExample {
                title: "Chord changes",
                code: r#"
                    chords: $saw(seq := $`<c3:M7 a2:m7 d3:m9 g2:7^1>`)
                      .lpf('c5', 1)
                      .amp($adsr(seq))
                      .track({ gain: 4 })
                "#,
            }],
        },
        DocSection {
            title: "Scales",
            body: "A scale in parentheses right after a note plays all its notes at once, from \
                   the root up within one octave, each on a voice of its own. Scale patterns don't \
                   take scales.",
            table: Some(DocTable {
                columns: &["Form", "Example", "Gives"],
                rows: &[
                    &[
                        "a scale name",
                        "`d3(dorian)`",
                        "major, minor, dorian, phrygian, lydian, mixolydian, locrian, harmonic minor, melodic minor, pentatonic major, pentatonic minor, blues, whole tone, chromatic",
                    ],
                    &[
                        "semitones",
                        "`c(0 3 7 10)`",
                        "your own scale, within an octave",
                    ],
                    &[
                        "a tuning",
                        "`a(just)`, `c(pythag)`",
                        "all 12 steps in that tuning",
                    ],
                    &[
                        "a tuning and semitones",
                        "`c(just 0 4 7)`",
                        "your own scale in that tuning",
                    ],
                ],
            }),
            examples: &[DocExample {
                title: "A drone on a scale",
                code: r#"
                    drone: $sine($`d2(minor)`).amp(0.2)
                "#,
            }],
        },
        DocSection {
            title: "Stacks",
            body: "`a b, c d` plays comma-separated patterns at the same time, each with its \
                   own timing and its own voices.",
            table: None,
            examples: &[DocExample {
                title: "Melody over a drone",
                code: r#"
                    melody: $saw(seq := $`c4 eb4 g4 bb4, c3`)
                      .lpf('c5', 1)
                      .amp($adsr(seq))
                "#,
            }],
        },
        DocSection {
            title: "Random choice",
            body: "`a|b|c` picks one option each time the slot comes round, and `?` after an \
                   element drops it at random.",
            table: None,
            examples: &[DocExample {
                title: "A melody that never quite repeats",
                code: r#"
                    melody: $sine(seq := $`c4 [eb4|g4|bb4] f4? [g4|c5]`).amp(
                      $adsr(seq),
                    )
                "#,
            }],
        },
        DocSection {
            title: "Kits",
            body: "`.kit(['bd', 'sd', …])` plays a pattern's words as the hits of a kit, each \
                   symbol on a lane of its own in order. `.k` reads a symbol's lane by name, \
                   with every output: `drums.k.sd` is `drums[1]`. With no symbols the kit is \
                   `bd sd ch oh cp rs lt ht`. A hit has no pitch, so its CV is 0, and a `'n` \
                   mark sets its velocity as a note's does.",
            table: None,
            examples: &[DocExample {
                title: "A drum kit",
                code: r#"
                    const drums = $`[bd ch oh ch] [sd ch [ch bd'3] oh]`.kit()
                    kick: $tr909.kick(drums.k.bd).amp(drums.k.bd._velocity)
                    snare: $tr909.snare(drums.k.sd)
                    hats: $tr808.hiHat(drums.k.ch, { open: drums.k.oh._gate })
                "#,
            }],
        },
        DocSection {
            title: "Modifiers",
            body: "Modifiers attach to an element with no space between and chain in any \
                   order. Their numbers can be patterns too: `c4*<2 3>` alternates doubling \
                   and tripling.",
            table: Some(DocTable {
                columns: &["Modifier", "Does", "Example"],
                rows: &[
                    &[
                        "`@n`",
                        "makes the element n slots long; `@` alone is 2",
                        "`c4@3 e4`",
                    ],
                    &[
                        "`_`",
                        "stretches the previous element by one slot",
                        "`c4 _ _ e4`",
                    ],
                    &["`*n`", "repeats the element n times in its slot", "`c4*3`"],
                    &[
                        "`/n`",
                        "spreads the element over n cycles",
                        "`[c4 e4 g4]/2`",
                    ],
                    &[
                        "`!n`",
                        "copies the element n times; `!` alone is 2",
                        "`c4!3 e4`",
                    ],
                    &[
                        "`?` or `?n`",
                        "drops the element at random, half the time or with chance n",
                        "`c4?0.3`",
                    ],
                    &[
                        "`(k,n)` or `(k,n,r)`",
                        "k evenly spread hits over n steps, rotated by r",
                        "`c2(3,8)`",
                    ],
                ],
            }),
            examples: &[DocExample {
                title: "Euclidean rhythm",
                code: r#"
                    melody: $pulse(seq := $`c2(3,8) [g2 c3](5,8,2)`)
                      .lpf('c5', 2)
                      .amp($adsr(seq))
                "#,
            }],
        },
    ],
    examples: &[DocExample {
        title: "Swung hats over a straight bass",
        code: r#"
            $setGroove($swing(0.6))
            const hats = $`c5*8`
            const bass = $cycle($`c2*4`, { groove: 0 })
            noise: $noise('white')
              .amp($perc(hats, { decay: 0.05 }))
              .amp(hats._velocity)
            melody: $saw(bass).lpf('c4', 1).amp($adsr(bass))
        "#,
    }],
};

#[module(
    name = "$cycle", stereo = mono,
    docs = CYCLE_DOCS,
    lanes_derive = seq_derive_lane_count,
    args(pattern),
    stateful,
    patch_update,
)]
pub struct Seq {
    outputs: SeqOutputs,
    params: SeqParams,
    state: SeqState,
    /// Per-lane voice state, one element per polyphonic lane. Sized to the
    /// derived lane count by the `#[module]` macro and carried across patch
    /// updates by the macro's per-element state transfer.
    lane_state: Box<[SeqLane]>,
}

/// Per-lane sequencer state.
#[derive(Default)]
struct SeqLane {
    /// Per-voice playback state.
    voice: VoiceState,
    /// Last CV voltage — holds through rest periods and state transfers. Also
    /// the "value the voice held before", used for nearest-value allocation.
    last_cv: f32,
    /// Velocity input latched at this voice's last onset.
    velocity: f32,
    /// Ramp into the upcoming note this voice has claimed.
    glide: Option<GlideRamp>,
    /// CV a ramp left this voice at when it ended without its onset. The voice
    /// holds it until its next onset or claim, so a pattern swap mid-ramp
    /// never snaps back to the old pitch.
    glide_hold: Option<f32>,
    /// A note a grid plays live on this lane, sounding over the pattern's.
    live: Option<LiveVoice>,
}

impl SeqLane {
    /// The pitch this voice sounds when no ramp drives it.
    fn held_cv(&self) -> f32 {
        self.glide_hold
            .or_else(|| {
                self.voice
                    .cached_hap
                    .and_then(|held| held.get_cv())
                    .map(|cv| cv as f32)
            })
            .unwrap_or(self.last_cv)
    }
}

impl GlideVoice for SeqLane {
    fn ramp(&self) -> Option<&GlideRamp> {
        self.glide.as_ref()
    }

    fn free_by(&self, onset: f64) -> bool {
        !self.voice.active
            || self
                .voice
                .cached_hap
                .is_some_and(|held| held.raw_end <= onset)
    }

    fn held_cv(&self) -> f32 {
        SeqLane::held_cv(self)
    }

    fn claim(&mut self, ramp: GlideRamp) {
        self.glide_hold = None;
        self.glide = Some(ramp);
    }
}

/// Module-level state for the Seq module.
struct SeqState {
    /// Previous frame's folded playhead position, for window-membership edge
    /// detection: a hap fires only when the playhead *enters* its window (an
    /// outside→inside transition), never because it is merely inside it.
    prev_logical: f64,
    /// Previous frame's clamped raw playhead, for lap detection: when the raw
    /// playhead crosses a ribbon seam, the window replays from the top, so the
    /// edge check must fire even a hap whose part contained `prev_logical`
    /// (e.g. one covering the entire window).
    prev_raw: f64,
    /// Keeps the grooved position from running backwards when the groove
    /// changes mid-play.
    groove_hold: GrooveHold,
    /// False until the first `update` not waiting for a late first step. On
    /// that frame there is no previous position, so every in-window onset fires (a fresh `$cycle` starts playing
    /// from the current position).
    started: bool,
    /// Scratch buffer for voice release — reused each frame to avoid heap alloc
    voices_to_release: ArrayVec<usize, PORT_MAX_LANES>,
    /// Scratch buffer for onset events awaiting voice allocation.
    events_to_process: ArrayVec<PendingEvent, PORT_MAX_LANES>,
    /// Pre-allocated DP scratch for nearest-value voice assignment. Boxed and
    /// built here (main thread) so the audio thread never allocates.
    assign: Box<AssignScratch>,
    /// Glide windows the playhead is inside that no voice has claimed yet.
    glides: GlideTracker,
    /// Live notes started so far, which ages each one.
    live_notes: u64,
    /// The shortest gate, in samples, at the rate `update` last ran at.
    hold: u32,
    /// The velocity a note starting now plays at, as `update` last read it:
    /// a live note starts between updates, where a patched input reads 0.
    velocity: f32,
}

impl Default for SeqState {
    fn default() -> Self {
        Self {
            prev_logical: 0.0,
            prev_raw: 0.0,
            groove_hold: GrooveHold::default(),
            started: false,
            voices_to_release: ArrayVec::new(),
            events_to_process: ArrayVec::new(),
            assign: Box::new(AssignScratch::default()),
            glides: GlideTracker::default(),
            live_notes: 0,
            hold: min_gate_samples(48_000.0),
            velocity: GATE_HIGH_VOLTAGE,
        }
    }
}

impl Seq {
    /// Look up the storage for `cycle` in the baked ribbon window.
    fn get_cycle_storage(&self, cycle: i64) -> Option<&SeqCycleStorage> {
        super::cache::get_cycle_storage(
            cycle,
            self.params.ribbon.0.floor() as i64,
            self.params.pattern.cached_haps(),
        )
    }

    /// True when the voice's held note no longer exists in the *current* baked
    /// pattern, matched on BOTH time-window AND value. Such a voice is a lingering
    /// old-pattern note and may be stolen for a new onset; a voice that still has
    /// an exact window+value match is a genuine continuation and is never stolen.
    ///
    /// Both keys are required. Window-only would wrongly keep an old `c4[0,1]`
    /// when the new pattern only has `e5[0,1]` at that geometry; value-only would
    /// wrongly keep it when the new pattern has `c4` at a *different* window (e.g.
    /// `[c4*2]`). Note: this is stricter than `resolve_hap_index`, whose
    /// geometry-only fallback is for highlight display, not steal eligibility.
    fn voice_is_orphan(&self, cached: &CachedHap) -> bool {
        let Some(storage) = self.get_cycle_storage(cached.cached_cycle) else {
            return true; // cycle no longer in the baked window → orphaned
        };
        !storage
            .haps
            .iter()
            .any(|h| cached.same_window(h) && h.value.same_pitch(&cached.value))
    }

    fn update(&mut self, sample_rate: f32) {
        // `raw` is the monotonic clock playhead (cycles, fractional). The
        // ribbon folds it into the baked window with a continuous-time modulo,
        // so a fractional `offset`/`length` defines a loop window whose seam
        // can fall mid-cycle. The window loops forever, phase-locked to the
        // clock: clock pos 0 plays the window start (`offset`). The groove
        // offset shifts when notes start; `straight` times how long they last.
        let straight = self
            .params
            .playhead
            .as_ref()
            .map_or(0.0, LaneSum::get_value_f64);
        let raw = self.state.groove_hold.apply(
            straight,
            straight + self.params.groove.value_or_zero() as f64,
        );
        let waiting = before_first_step(straight, raw);
        let velocity = self.params.velocity.value_or(GATE_HIGH_VOLTAGE);
        let hold = min_gate_samples(sample_rate);
        self.state.hold = hold;
        self.state.velocity = velocity;
        let num_lanes = self.lane_count();

        let (offset, length) = self.params.ribbon; // length > 0 (validated)
        // Fold the clock into the baked window. Clamp once for the window math
        // so a (deliberately wired) negative playhead pins to the window start
        // rather than producing a spurious mid-cycle phase. Release below keys
        // off the unclamped monotonic `straight`, tracking each note's true span.
        let raw_clamped = raw.max(0.0);
        let base = offset.floor() as i64; // first baked cycle = floor(offset)
        let phase = raw_clamped.rem_euclid(length); // [0, length)
        let pos = offset + phase; // playhead in the window, ∈ [offset, offset+length)
        // Integer cycle for the storage lookup and the `already_assigned`
        // dedup key. `pos.floor() >= base`, so the index below is never
        // negative.
        let current_cycle = pos.floor() as i64;
        // Playhead in the pattern's absolute frame — the same frame the baked
        // cycle's haps live in, so onset / `already_assigned` checks work
        // exactly as before. (For integer offset/length, `pos == old logical`.)
        let logical = pos;
        let storage_index = (current_cycle - base) as usize;

        // Window-membership edge detection baseline: capture last frame's folded
        // position, then advance it for this frame (on every frame not waiting
        // for a late first step, so the baseline stays correct even on the
        // no-pattern early-return below). A hap fires only on an
        // outside→inside transition (see the collection pass), so a mid-window
        // pattern swap or scrub does not re-trigger it.
        let prev_logical = self.state.prev_logical;
        let started = self.state.started;
        let prev_raw = self.state.prev_raw;
        if !waiting {
            self.state.prev_logical = logical;
            self.state.started = true;
            self.state.prev_raw = raw_clamped;
        }

        // Forward seam crossing: the raw playhead moved onto a new lap of the
        // window, so the whole window replays and in-window onsets fire again.
        // Both lap indices use the current `length`, so a ribbon edit cannot
        // fabricate a crossing on its own.
        let lap_wrapped = (raw_clamped / length).floor() > (prev_raw / length).floor();

        // Release voices whose notes have ended. A note's life is tracked in
        // the monotonic `straight` frame (two-sided, so a backward scrub also
        // frees), because `logical` wraps at the ribbon seam.
        self.state.voices_to_release.clear();
        for i in 0..num_lanes {
            if let Some(cached) = self.lane_state[i].voice.cached_hap
                && !cached.contains(straight)
            {
                self.state.voices_to_release.push(i);
            }
        }
        for i in self.state.voices_to_release.iter().copied() {
            self.lane_state[i].voice.active = false;
            self.lane_state[i].voice.cached_hap = None;
            self.lane_state[i]
                .voice
                .gate
                .set_state(TempGateState::Low, TempGateState::Low, 0);
        }

        let mut voices_changed = !self.state.voices_to_release.is_empty();
        // Glide windows are tracked by the playhead stepping forward within a
        // lap; anything else, or a new bake, rescans them.
        let rescan_glides = self.state.glides.rescan
            || !started
            || raw_clamped < prev_raw
            || raw_clamped - prev_raw >= length
            || (!lap_wrapped && logical < prev_logical);
        let step = (raw_clamped - prev_raw).abs();
        for lane in &mut self.lane_state[..num_lanes] {
            if let Some(ramp) = lane.glide
                && !(ramp.in_range(raw_clamped, step)
                    && (!rescan_glides
                        || ramp.target_exists(base, self.params.pattern.cached_haps())))
            {
                lane.glide_hold = Some(ramp.value_at(raw_clamped));
                lane.glide = None;
                voices_changed = true;
            }
        }

        if self.params.pattern.pattern().is_none() {
            for lane in 0..num_lanes {
                self.outputs.cv.set(lane, 0.0);
                self.outputs
                    .velocity
                    .set(lane, self.lane_state[lane].velocity);
                self.outputs
                    .gate
                    .set(lane, self.lane_state[lane].voice.gate.process());
                self.outputs
                    .trig
                    .set(lane, self.lane_state[lane].voice.trigger.process());
            }
            return;
        }
        if waiting {
            self.write_voice_outputs(raw_clamped);
            return;
        }

        // Collect new onsets for this frame, then dispatch to voices in a
        // separate pass so we don't hold a borrow of cycle storage while
        // mutating voice state.
        let events_to_process = &mut self.state.events_to_process;
        events_to_process.clear();
        let storage_opt = self.params.pattern.cached_haps().get(storage_index);
        if let Some(storage) = storage_opt {
            let haps = &storage.haps;
            // A forward step can only enter haps whose part starts in
            // `(prev_logical, logical]`: one starting at or before
            // `prev_logical` that still holds `logical` held `prev_logical`
            // too. Haps are sorted by `part_begin`, so that is a binary-searched
            // slice; any other step scans the whole cycle.
            let candidates = if started && !lap_wrapped && prev_logical <= logical {
                haps.partition_point(|h| h.part_begin <= prev_logical)
                    ..haps.partition_point(|h| h.part_begin <= logical)
            } else {
                0..haps.len()
            };
            for hap_index in candidates {
                let hap = &haps[hap_index];
                if !hap.has_onset || logical < hap.part_begin || logical >= hap.part_end {
                    continue;
                }
                if hap.value.is_rest() {
                    continue;
                }
                // Window-membership edge: fire only on *entering* the window. Skip
                // if the playhead was already inside it last frame — a mid-window
                // pattern swap, a scrub that lands inside, or a paused playhead is
                // not an onset. (`started` is false on the very first frame, so a
                // fresh module fires its in-window notes.) A seam crossing resets
                // the edge: a hap whose part spans the entire window re-fires once
                // per lap; a note still sounding across the seam stays suppressed
                // by the `already_assigned` dedup below.
                if started
                    && !lap_wrapped
                    && prev_logical >= hap.part_begin
                    && prev_logical < hap.part_end
                {
                    continue;
                }
                let hap_index = hap_index as u32;
                let already_assigned = (0..num_lanes).any(|i| {
                    self.lane_state[i]
                        .voice
                        .cached_hap
                        .map(|existing| {
                            existing.hap_index == hap_index
                                && existing.cached_cycle == current_cycle
                        })
                        .unwrap_or(false)
                });
                if already_assigned {
                    continue;
                }
                if events_to_process.remaining_capacity() == 0 {
                    break;
                }
                events_to_process.push(PendingEvent {
                    hap_index,
                    whole_begin: hap.whole_begin,
                    whole_end: hap.whole_end,
                    value: hap.value,
                });
            }
        }

        // Assign this frame's onsets to voices by nearest previously-held value
        // (voice leading). Tier 1 draws from the free (inactive) voices. If
        // they run out, Tier 2 takes voices whose note has passed its grooved
        // end and only sounds to keep its length, then Tier 3 steals "orphaned"
        // voices — old-pattern notes that no longer exist in the current
        // pattern — so a new hap is never dropped while a stale note rings. A
        // current-pattern continuation is never stolen. Onsets with no free,
        // ended or orphan voice are dropped.
        //
        // A gliding onset goes to the voice that claimed it. Tier 4 gives a
        // claimed voice to another onset only when nothing else is left; the
        // cancelled ramp is claimed again after that onset.
        let n = self.state.events_to_process.len();
        voices_changed |= n > 0;
        if n > 0 {
            let mut assigned: [Option<usize>; PORT_MAX_LANES] = [None; PORT_MAX_LANES];
            for (ei, event) in self.state.events_to_process.iter().enumerate() {
                // A kit hit plays its own lane.
                assigned[ei] = match event.value.lane() {
                    Some(lane) => Some(lane as usize).filter(|&lane| lane < num_lanes),
                    None => (0..num_lanes).find(|&i| {
                        self.lane_state[i]
                            .glide
                            .is_some_and(|ramp| ramp.targets(current_cycle, event.hap_index))
                    }),
                };
            }
            let claimed = |lane: &SeqLane| lane.glide.is_some();

            // Tier 1: free voices.
            let mut free: ArrayVec<usize, PORT_MAX_LANES> = ArrayVec::new();
            for i in 0..num_lanes {
                let lane = &self.lane_state[i];
                if !lane.voice.active && !claimed(lane) && lane.live.is_none() {
                    free.push(i);
                }
            }
            {
                let SeqState {
                    events_to_process,
                    assign,
                    ..
                } = &mut self.state;
                assign_nearest(
                    events_to_process,
                    &mut assigned,
                    &free,
                    &self.lane_state,
                    assign,
                );
            }

            // Tier 2: voices past their grooved end, computed lazily only when
            // onsets remain unplaced.
            if (0..n).any(|ei| assigned[ei].is_none()) {
                let mut ended: ArrayVec<usize, PORT_MAX_LANES> = ArrayVec::new();
                for i in 0..num_lanes {
                    if self.lane_state[i].voice.active
                        && !claimed(&self.lane_state[i])
                        && let Some(cached) = self.lane_state[i].voice.cached_hap
                        && raw >= cached.raw_end
                    {
                        ended.push(i);
                    }
                }
                let SeqState {
                    events_to_process,
                    assign,
                    ..
                } = &mut self.state;
                assign_nearest(
                    events_to_process,
                    &mut assigned,
                    &ended,
                    &self.lane_state,
                    assign,
                );
            }

            // Tier 3: steal orphaned voices, computed lazily only when onsets
            // remain unplaced (the steady state never reaches here).
            if (0..n).any(|ei| assigned[ei].is_none()) {
                let mut orphans: ArrayVec<usize, PORT_MAX_LANES> = ArrayVec::new();
                for i in 0..num_lanes {
                    if self.lane_state[i].voice.active
                        && !claimed(&self.lane_state[i])
                        && !assigned[..n].contains(&Some(i))
                        && let Some(cached) = self.lane_state[i].voice.cached_hap
                        && self.voice_is_orphan(&cached)
                    {
                        orphans.push(i);
                    }
                }
                let SeqState {
                    events_to_process,
                    assign,
                    ..
                } = &mut self.state;
                assign_nearest(
                    events_to_process,
                    &mut assigned,
                    &orphans,
                    &self.lane_state,
                    assign,
                );
            }

            // Tier 4: claimed voices.
            if (0..n).any(|ei| assigned[ei].is_none()) {
                let mut claimed_voices: ArrayVec<usize, PORT_MAX_LANES> = ArrayVec::new();
                for i in 0..num_lanes {
                    if claimed(&self.lane_state[i]) && !assigned[..n].contains(&Some(i)) {
                        claimed_voices.push(i);
                    }
                }
                let SeqState {
                    events_to_process,
                    assign,
                    ..
                } = &mut self.state;
                assign_nearest(
                    events_to_process,
                    &mut assigned,
                    &claimed_voices,
                    &self.lane_state,
                    assign,
                );
            }

            // Apply the chosen voice for each placed onset. Map the note's logical
            // span onto the straight clock so release keys off monotonic straight
            // time and the note plays its full length across the ribbon wrap. A stolen voice re-triggers (gate Low→High), cutting its old note.
            for (ei, &voice) in assigned[..n].iter().enumerate() {
                let Some(voice_idx) = voice else {
                    continue;
                };
                let event = self.state.events_to_process[ei];
                self.lane_state[voice_idx].velocity = velocity * event.value.velocity();
                if let Some(ramp) = self.lane_state[voice_idx].glide.take()
                    && !ramp.targets(current_cycle, event.hap_index)
                {
                    self.state.glides.push(ramp.target);
                }
                self.lane_state[voice_idx].glide_hold = None;
                let voice = &mut self.lane_state[voice_idx].voice;
                voice.cached_hap = Some(CachedHap {
                    hap_index: event.hap_index,
                    cached_cycle: current_cycle,
                    whole_begin: event.whole_begin,
                    whole_end: event.whole_end,
                    raw_end: raw + (event.whole_end - logical),
                    straight_begin: straight - (logical - event.whole_begin),
                    straight_end: straight + (event.whole_end - logical),
                    value: event.value,
                });
                voice.active = true;
                voice
                    .gate
                    .set_state(TempGateState::Low, TempGateState::High, hold);
                voice
                    .trigger
                    .set_state(TempGateState::High, TempGateState::Low, hold);
            }
        }

        self.state.glides.advance(
            &self.params.pattern.glide,
            &Playhead {
                raw: raw_clamped,
                pos,
                prev_pos: prev_logical,
                lap_wrapped,
                offset,
                length,
            },
            rescan_glides,
            &mut self.lane_state[..num_lanes],
            voices_changed,
        );

        self.write_voice_outputs(raw_clamped);
    }

    fn write_voice_outputs(&mut self, raw: f64) {
        for lane_index in 0..self.lane_count() {
            let lane = &mut self.lane_state[lane_index];
            if let Some(cached) = lane.voice.cached_hap
                && let Some(cv) = cached.get_cv()
            {
                lane.last_cv = cv as f32;
            }
            let cv = match lane.glide {
                Some(ramp) => ramp.value_at(raw),
                None => lane.glide_hold.unwrap_or(lane.last_cv),
            };
            let mut gate = lane.voice.gate.process();
            let mut trig = lane.voice.trigger.process();
            let (cv, velocity) = match &mut lane.live {
                Some(live) => {
                    gate = live.gate.process();
                    trig = live.trigger.process();
                    (live.cv, live.velocity)
                }
                None => (cv, lane.velocity),
            };
            self.outputs.cv.set(lane_index, cv);
            self.outputs.gate.set(lane_index, gate);
            self.outputs.trig.set(lane_index, trig);
            self.outputs.velocity.set(lane_index, velocity);
        }
    }

    /// Start or stop a note a grid plays live. A note takes a lane by
    /// [`live_lane`]; a kit hit plays its own lane. A stopped note's lane
    /// holds its pitch until the pattern plays the next.
    fn on_live_note(
        &mut self,
        note: &modular_runtime::types::LiveNote,
    ) -> modular_runtime::napi::Result<()> {
        let num_lanes = self.lane_count();
        if !note.on {
            for lane in &mut self.lane_state[..num_lanes] {
                if let Some(live) = lane.live.filter(|live| live.key == note.key) {
                    lane.last_cv = live.cv;
                    lane.velocity = live.velocity;
                    lane.live = None;
                }
            }
            return Ok(());
        }
        let index = if note.kit {
            Some(note.key as usize).filter(|&lane| lane < num_lanes)
        } else {
            let mut lanes = [LaneUse {
                live: None,
                playing: false,
            }; PORT_MAX_LANES];
            for (use_, lane) in lanes.iter_mut().zip(&self.lane_state[..num_lanes]) {
                *use_ = LaneUse {
                    live: lane.live.map(|live| (live.key, live.age)),
                    playing: lane.voice.active,
                };
            }
            live_lane(&lanes[..num_lanes], note.key)
        };
        let Some(index) = index else {
            return Ok(());
        };
        let lane = &mut self.lane_state[index];
        let cv = if note.kit {
            lane.last_cv
        } else {
            (note.key as f32 - 60.0) / 12.0
        };
        let velocity = self.state.velocity;
        self.state.live_notes += 1;
        lane.live = Some(LiveVoice::start(
            note.key,
            cv,
            velocity,
            self.state.live_notes,
            self.state.hold,
        ));
        Ok(())
    }
}

/// Onset event awaiting voice allocation. Scalars only — no heap reference.
#[derive(Clone, Copy, Debug)]
struct PendingEvent {
    hap_index: u32,
    whole_begin: f64,
    whole_end: f64,
    value: SeqValue,
}

/// Square dimension of the assignment DP table: one extra row/column for the
/// empty prefix. Scales with `PORT_MAX_LANES`, so a future lane bump
/// resizes the scratch automatically.
const DP_DIM: usize = PORT_MAX_LANES + 1;

/// Pre-allocated scratch for the voice-assignment DP ([`assign_nearest`]). One
/// decision bit per cell; boxed in `SeqState` and built on the main thread so
/// the audio thread never allocates.
struct AssignScratch {
    /// `decision[i * DP_DIM + j]` records the choice at cell `(i, j)`:
    /// `true` = match row item `i-1` to column item `j-1`; `false` = skip
    /// column `j-1`. Only the cells visited by the current call are written
    /// before they are read back, so the table needs no per-call clear.
    decision: [bool; DP_DIM * DP_DIM],
}

impl Default for AssignScratch {
    fn default() -> Self {
        Self {
            decision: [false; DP_DIM * DP_DIM],
        }
    }
}

/// Assign the still-unplaced onsets in `events` to `candidates` voices so that
/// total pitch movement `Σ |onset voltage − last_cv[voice]|` is minimized — the
/// provably-optimal voice leading, not a greedy approximation.
///
/// Because the cost is `|Δvalue|` on a line, the optimal matching is
/// order-preserving: sort both sides by value and match them with a 1-D DP
/// (`dp[i][j] = min(skip column j, match row i to column j + cost)`). The
/// shorter side is fully matched; the longer side contributes a chosen subset.
/// Runs in `O(E·V)` (plus an `O(N log N)` in-place sort), versus the cubic of a
/// repeated global-nearest scan — cheap even at the max lane count.
///
/// Onsets already placed (by an earlier tier) are skipped, so this is called
/// once per tier (free, ended, then orphaned voices). Allocation-free: fixed
/// `[_; PORT_MAX_LANES]` stacks, an in-place `sort_unstable`, and the boxed
/// `scratch` decision table. Each candidate's previously-held value is read
/// from `lane_state[voice].last_cv`.
fn assign_nearest(
    events: &[PendingEvent],
    assigned: &mut [Option<usize>; PORT_MAX_LANES],
    candidates: &[usize],
    lane_state: &[SeqLane],
    scratch: &mut AssignScratch,
) {
    // Gather the unplaced onsets and the candidate voices as (value, index)
    // pairs. Index is the tie-break so the comparator is a total order, making
    // the allocation-free unstable sort deterministic.
    let mut evs: ArrayVec<(f32, u32), PORT_MAX_LANES> = ArrayVec::new();
    for (ei, ev) in events.iter().enumerate() {
        if assigned[ei].is_none() {
            evs.push((ev.value.to_voltage().unwrap_or(0.0) as f32, ei as u32));
        }
    }
    let mut cands: ArrayVec<(f32, u32), PORT_MAX_LANES> = ArrayVec::new();
    for &vidx in candidates {
        cands.push((lane_state[vidx].last_cv, vidx as u32));
    }
    if evs.is_empty() || cands.is_empty() {
        return;
    }
    let by_value = |a: &(f32, u32), b: &(f32, u32)| {
        a.0.partial_cmp(&b.0)
            .unwrap_or(Ordering::Equal)
            .then(a.1.cmp(&b.1))
    };
    evs.sort_unstable_by(by_value);
    cands.sort_unstable_by(by_value);

    // Rows = shorter side (every item matched); cols = longer side (a subset is
    // chosen). Whether events or candidates are the rows flips which index in a
    // matched pair is the event vs the voice.
    let events_are_rows = evs.len() <= cands.len();
    let (rows, cols): (&[_], &[_]) = if events_are_rows {
        (&evs, &cands)
    } else {
        (&cands, &evs)
    };
    let s = rows.len();
    let l = cols.len();

    // Order-preserving min-cost DP, rolled to two rows. `dp[j]` is the cost of
    // matching the first `i` row items into the first `j` columns; +∞ marks an
    // infeasible prefix (fewer columns than rows).
    let mut dp_prev = [f32::INFINITY; DP_DIM];
    let mut dp_cur = [f32::INFINITY; DP_DIM];
    for slot in dp_prev.iter_mut().take(l + 1) {
        *slot = 0.0; // row 0: nothing matched yet, cost 0 for any column count
    }
    for i in 1..=s {
        dp_cur[0] = f32::INFINITY; // can't match ≥1 items into 0 columns
        for j in 1..=l {
            let skip = dp_cur[j - 1];
            let take = if dp_prev[j - 1].is_finite() {
                dp_prev[j - 1] + (rows[i - 1].0 - cols[j - 1].0).abs()
            } else {
                f32::INFINITY
            };
            // Prefer skip on ties → the lowest-index (after sort) column wins,
            // matching the old lowest-voice-index tie-break.
            if take < skip {
                dp_cur[j] = take;
                scratch.decision[i * DP_DIM + j] = true;
            } else {
                dp_cur[j] = skip;
                scratch.decision[i * DP_DIM + j] = false;
            }
        }
        std::mem::swap(&mut dp_prev, &mut dp_cur);
    }

    // Backtrack from (s, l), recording matched pairs into `assigned`.
    let mut i = s;
    let mut j = l;
    while i > 0 && j > 0 {
        if scratch.decision[i * DP_DIM + j] {
            let row_idx = rows[i - 1].1 as usize;
            let col_idx = cols[j - 1].1 as usize;
            let (event_index, voice_index) = if events_are_rows {
                (row_idx, col_idx)
            } else {
                (col_idx, row_idx)
            };
            assigned[event_index] = Some(voice_index);
            i -= 1;
            j -= 1;
        } else {
            j -= 1;
        }
    }
}

/// Resolve the hap in `storage` that the voice's cached scalars describe.
///
/// The voice's `cached.hap_index` is frozen at onset time against whatever
/// cache geometry was current then. A live patch re-run can `std::mem::swap`
/// an old `SeqState` into a freshly-baked module whose `get_state` reads a
/// re-built cache; the cached index then misses or points at a hap with
/// different geometry. This read-only resolver trusts `cached.hap_index`
/// only when it is in range AND its `whole_begin`/`whole_end` match the
/// voice's held scalars; otherwise it linear-scans the cycle's haps for the
/// matching geometry. `cached.hap_index` is owned by the audio thread and is
/// never written here.
fn resolve_hap_index(storage: &SeqCycleStorage, cached: &CachedHap) -> Option<usize> {
    let geometry_matches = |hap: &super::seq_value::SeqCycleHap| cached.same_window(hap);
    // Held value disambiguates two simultaneous same-geometry haps (a chord /
    // stacked source) that would otherwise alias onto the same index. It is a
    // tie-breaker, not a requirement: a live state transfer onto a pattern
    // with different values must still re-resolve by geometry alone.
    let value_matches = |value: &SeqValue| value.same_pitch(&cached.value);
    let idx = cached.hap_index as usize;
    if let Some(hap) = storage.haps.get(idx)
        && geometry_matches(hap)
        && value_matches(&hap.value)
    {
        return Some(idx);
    }
    storage
        .haps
        .iter()
        .position(|h| geometry_matches(h) && value_matches(&h.value))
        .or_else(|| storage.haps.iter().position(geometry_matches))
}

impl modular_runtime::types::StatefulModule for Seq {
    /// Write the currently-highlighted step spans into `out` on the audio thread,
    /// without allocating. The parts that don't change while playing (`source`,
    /// `all_spans`, `argument_spans`) live on the main thread and are merged with
    /// this snapshot on poll (see [`crate::seq::highlight`]).
    ///
    /// Spans are stored by source index; the main thread maps index `i` to the
    /// editor key `"pattern"` or `"pattern.{i}"` from the same params.
    fn write_module_state(&self, out: &mut dyn modular_runtime::module_state::ModuleLiveState) {
        let Some(out) = out
            .as_any_mut()
            .downcast_mut::<crate::seq::SeqHighlightState>()
        else {
            return;
        };
        out.reset();
        out.position = self.state.started.then_some(self.state.prev_logical);
        let num_lanes = self.lane_count().clamp(1, PORT_MAX_LANES);
        let num_sources = self.params.pattern.per_source().len().max(1);

        for lane in self.lane_state.iter().take(num_lanes) {
            let voice = &lane.voice;
            if let Some(cached) = voice.cached_hap
                && !cached.is_rest()
                && let Some(storage) = self.get_cycle_storage(cached.cached_cycle)
                && let Some(hap_index) = resolve_hap_index(storage, &cached)
                && let Some(hap) = storage.haps.get(hap_index)
            {
                let start = hap.span_offset as usize;
                let end = start + hap.span_len as usize;
                for span in &storage.span_arena[start..end] {
                    let idx = span.pattern_idx as usize;
                    if idx < num_sources {
                        out.push_span(idx, span.start, span.end);
                    }
                }
            }
        }
    }
}

impl modular_runtime::types::PatchUpdateHandler for Seq {
    /// A patch update may bring a new bake, so the glide windows rescan.
    fn on_patch_update(&mut self) {
        self.state.glides.rescan = true;
    }
}

message_handlers!(impl Seq {
    LiveNote(note) => Seq::on_live_note,
});

#[cfg(test)]
mod tests {
    use super::*;

    fn params_with_ribbon(ribbon: (f64, f64)) -> SeqParams {
        SeqParams {
            pattern: SeqPatternParam::default(),
            playhead: None,
            groove: None,
            velocity: None,
            lanes: None,
            ribbon,
            pattern_source: String::new(),
        }
    }

    fn reject_message(ribbon: (f64, f64)) -> Option<String> {
        seq_bake_ribbon(params_with_ribbon(ribbon), deserr::ValuePointerRef::Origin)
            .err()
            .map(|e| e.to_string())
    }

    /// NaN / ±∞ cannot reach this hook through the JSON graph (serde_json
    /// rejects non-finite numbers), but the hook guards finiteness directly so
    /// no caller can ever drive `floor`/`ceil`/`rem_euclid` with a non-finite
    /// ribbon value. The finite check runs first, ahead of the magnitude
    /// bounds, so ±∞ is reported as non-finite rather than over-cap.
    #[test]
    fn seq_bake_ribbon_rejects_non_finite() {
        for bad in [
            (f64::NAN, 4.0),
            (0.0, f64::NAN),
            (f64::INFINITY, 4.0),
            (0.0, f64::INFINITY),
            (f64::NEG_INFINITY, 4.0),
            (0.0, f64::NEG_INFINITY),
        ] {
            let msg = reject_message(bad)
                .unwrap_or_else(|| panic!("expected rejection for ribbon {bad:?}"));
            assert!(
                msg.contains("ribbon values must be finite"),
                "ribbon {bad:?} got: {msg}"
            );
        }
    }

    #[test]
    fn seq_bake_ribbon_accepts_finite_fractional() {
        assert!(
            seq_bake_ribbon(
                params_with_ribbon((0.5, 1.5)),
                deserr::ValuePointerRef::Origin
            )
            .is_ok(),
            "a finite fractional ribbon must pass the bounds hook"
        );
    }

    fn ev(v: f64) -> PendingEvent {
        PendingEvent {
            hap_index: 0,
            whole_begin: 0.0,
            whole_end: 1.0,
            value: SeqValue::voltage(v),
        }
    }

    /// Run `assign_nearest` over the given events and candidate voices (with the
    /// given `last_cv` for the referenced voices) and return the assignment.
    fn run_assign(
        events: &[PendingEvent],
        cands: &[usize],
        cv: &[(usize, f32)],
    ) -> Vec<Option<usize>> {
        let mut lanes: Vec<SeqLane> = (0..PORT_MAX_LANES).map(|_| SeqLane::default()).collect();
        for &(i, v) in cv {
            lanes[i].last_cv = v;
        }
        let mut assigned = [None; PORT_MAX_LANES];
        let mut scratch = AssignScratch::default();
        assign_nearest(events, &mut assigned, cands, &lanes, &mut scratch);
        assigned[..events.len()].to_vec()
    }

    #[test]
    fn assign_nearest_picks_optimal_subset_not_rank_match() {
        // Events 0 V and 10 V; three voices last held 0, 1, 10 V. The optimal
        // (min total movement) matching is 0→v0 and 10→v2 (cost 0). A naive
        // sorted rank-match (0→v0, 10→v1) would cost 9 — this guards that the DP
        // chooses *which* voices, not just pairs them in order.
        let got = run_assign(
            &[ev(0.0), ev(10.0)],
            &[0, 1, 2],
            &[(0, 0.0), (1, 1.0), (2, 10.0)],
        );
        assert_eq!(got[0], Some(0), "0 V → voice 0");
        assert_eq!(got[1], Some(2), "10 V → voice 2 (last_cv 10), not voice 1");
    }

    #[test]
    fn assign_nearest_drops_excess_onsets_optimally() {
        // Three events, two voices: place the two with zero movement (0→v0,
        // 10→v1) and drop the middle 5 V onset.
        let got = run_assign(
            &[ev(0.0), ev(5.0), ev(10.0)],
            &[0, 1],
            &[(0, 0.0), (1, 10.0)],
        );
        assert_eq!(got[0], Some(0));
        assert_eq!(got[2], Some(1));
        assert_eq!(got[1], None, "the 5 V event is dropped (only two voices)");
    }

    #[test]
    fn assign_nearest_minimizes_total_movement_three_voices() {
        // Voices last held 0, 1, 2 V; onsets at 2, 1, 0 V (reversed order). Each
        // onset must land on the voice already at its pitch (total movement 0),
        // regardless of event order.
        let got = run_assign(
            &[ev(2.0), ev(1.0), ev(0.0)],
            &[0, 1, 2],
            &[(0, 0.0), (1, 1.0), (2, 2.0)],
        );
        assert_eq!(got[0], Some(2), "2 V → voice 2");
        assert_eq!(got[1], Some(1), "1 V → voice 1");
        assert_eq!(got[2], Some(0), "0 V → voice 0");
    }

    #[test]
    fn assign_nearest_identical_values_use_distinct_voices() {
        // Two onsets at the same value with two equal-prior voices: both placed
        // on distinct voices (no collapse), deterministically by index.
        let got = run_assign(&[ev(0.0), ev(0.0)], &[0, 1], &[(0, 0.0), (1, 0.0)]);
        assert!(got[0].is_some() && got[1].is_some(), "both onsets placed");
        assert_ne!(got[0], got[1], "onsets take distinct voices");
    }
}
