use deserr::Deserr;
use modular_runtime::napi::Result;
use schemars::JsonSchema;

use modular_dsp_common::utils::rng::LcgRng;
use modular_dsp_common::utils::{
    GATE_HIGH_VOLTAGE, GATE_LOW_VOLTAGE, SchmittState, SchmittTrigger,
};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::param_errors::ModuleParamErrors;
use modular_runtime::poly::{LaneSum, PORT_MAX_LANES, PolyOutput, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::ClockMessages;

pub mod picker;
#[cfg(test)]
mod tests;

const MAX_OCTAVES: u32 = 4;

/// Fills `notes` with the notes of `input` whose `gate` lane is high (every
/// lane without one), lowest first, and returns how many. `gate_triggers`
/// holds one trigger per input lane.
fn held_notes(
    input: &PolySignal,
    gate: Option<&PolySignal>,
    gate_triggers: &mut [SchmittTrigger; PORT_MAX_LANES],
    notes: &mut [f32; PORT_MAX_LANES],
) -> usize {
    let lanes = input.lanes().clamp(1, PORT_MAX_LANES);
    let mut count = 0;
    for (lane, trigger) in gate_triggers.iter_mut().enumerate().take(lanes) {
        if let Some(gate) = gate {
            trigger.process(gate.get_value(lane));
            if trigger.state() != SchmittState::High {
                continue;
            }
        }
        let note = input.get_value(lane);
        let mut at = count;
        while at > 0 && notes[at - 1].total_cmp(&note).is_gt() {
            notes[at] = notes[at - 1];
            at -= 1;
        }
        notes[at] = note;
        count += 1;
    }
    count
}

/// The pitch of `index` in `notes` repeated in every octave, counting up from
/// the lowest: past the top it climbs an octave, below 0 it falls one.
fn expanded(notes: &[f32], index: i64) -> f32 {
    let count = notes.len() as i64;
    notes[index.rem_euclid(count) as usize] + index.div_euclid(count) as f32
}

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields, validate = validate_arp_params -> ModuleParamErrors)]
struct ArpParams {
    #[input("the notes to arpeggiate, one per lane, in any order", type = pitch)]
    input: PolySignal,
    #[input("plays the next note", type = trig)]
    next: LaneSum,
    #[input("the order the notes play in", default = "up")]
    #[serde(default)]
    #[deserr(default)]
    mode: ArpMode,
    #[input("how many octaves the pattern climbs through, repeating the notes an octave higher each time", range = (1, 4))]
    #[serde(default = "default_octaves")]
    #[deserr(default = default_octaves())]
    octaves: u32,
    #[input(
        "turns notes on and off: input lane N plays only while gate lane N is high",
        type = gate,
    )]
    #[deserr(default)]
    gate: Option<PolySignal>,
    #[input("the next `next` trigger plays the pattern's first note", type = trig)]
    #[deserr(default)]
    reset: Option<LaneSum>,
    #[input("picks the random modes' sequence, which repeats from each reset")]
    #[serde(default)]
    #[deserr(default)]
    seed: u32,
}

fn default_octaves() -> u32 {
    1
}

fn validate_arp_params(
    params: ArpParams,
    _location: deserr::ValuePointerRef,
) -> std::result::Result<ArpParams, ModuleParamErrors> {
    if !(1..=MAX_OCTAVES).contains(&params.octaves) {
        let mut err = ModuleParamErrors::default();
        err.add(
            "octaves".to_string(),
            format!(
                "must be between 1 and {MAX_OCTAVES}, got {}",
                params.octaves
            ),
        );
        return Err(err);
    }
    Ok(params)
}

#[derive(Clone, Copy, Deserr, JsonSchema, Debug, PartialEq, Eq, Connect, Default)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase)]
enum ArpMode {
    /// lowest to highest
    #[default]
    Up,
    /// highest to lowest
    Down,
    /// up then down, playing the top and bottom notes once
    UpDown,
    /// up then down, playing the top and bottom notes twice
    UpAndDown,
    /// down then up, playing the bottom and top notes once
    DownUp,
    /// down then up, playing the bottom and top notes twice
    DownAndUp,
    /// from the outside in: lowest, highest, second lowest, second highest
    Converge,
    /// from the middle out, the reverse of converge
    Diverge,
    /// any note each step, repeats included
    Random,
    /// any note but the one just played
    RandomOther,
}

/// The steps one pass of `mode` takes over `count` notes.
fn period(mode: ArpMode, count: usize) -> usize {
    match mode {
        ArpMode::UpDown | ArpMode::DownUp if count > 1 => 2 * count - 2,
        ArpMode::UpAndDown | ArpMode::DownAndUp => 2 * count,
        _ => count,
    }
}

/// The note, counting up from the lowest, that step `pos` of `mode` plays.
/// `pos` is below `period(mode, count)`; the random modes play no fixed
/// order, so they start from the lowest.
fn note_index(mode: ArpMode, pos: usize, count: usize) -> usize {
    let top = count - 1;
    let converge = |pos: usize| {
        if pos.is_multiple_of(2) {
            pos / 2
        } else {
            top - pos / 2
        }
    };
    let up_down = |pos: usize| if pos < count { pos } else { 2 * top - pos };
    let up_and_down = |pos: usize| {
        if pos < count {
            pos
        } else {
            2 * count - 1 - pos
        }
    };
    match mode {
        ArpMode::Up | ArpMode::Random | ArpMode::RandomOther => pos,
        ArpMode::Down => top - pos,
        ArpMode::UpDown => up_down(pos),
        ArpMode::UpAndDown => up_and_down(pos),
        ArpMode::DownUp => top - up_down(pos),
        ArpMode::DownAndUp => top - up_and_down(pos),
        ArpMode::Converge => converge(pos),
        ArpMode::Diverge => converge(top - pos),
    }
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ArpOutputs {
    #[output("output", "the note playing, held until the next", type = pitch, default)]
    output: PolyOutput,
    #[output("gate", "high while any note is held", type = gate)]
    gate: PolyOutput,
}

fn arp_derive_lane_count(_params: &ArpParams) -> usize {
    1
}

const ARP_DOCS: ModuleDocs = ModuleDocs {
    summary: "Arpeggiator",
    description: "Plays the notes of a chord one at a time, moving to the next on each `next` \
                  trigger. Patch `gate` to play only the notes held, as from `$midiCV`; \
                  with every note released the pitch holds and `gate` goes low.",
    categories: &[ReferenceCategory::Sequencer],
    sections: &[],
    examples: &[
        DocExample {
            title: "A chord up and down over two octaves",
            code: r#"
                const notes = $arp('c3:M7', $clock._beatTrigger, 'upDown', {
                  octaves: 2,
                })
                lead: $saw(notes)
                  .lpf('c5', 2)
                  .amp($perc($clock._beatTrigger, { decay: 0.2 }))
            "#,
        },
        DocExample {
            title: "Arpeggiating the keys you hold",
            code: r#"
                const midi = $midiCV({ lanes: 4 })
                const arp = $arp(midi, $clock._beatTrigger, 'converge', {
                  gate: midi._gate,
                })
                keys: $pulse(arp)
                  .amp($perc($clock._beatTrigger, { decay: 0.3 }))
                  .amp(arp._gate)
            "#,
        },
    ],
};

#[module(name = "$arp", stereo = mono, docs = ARP_DOCS, lanes_derive = arp_derive_lane_count, args(input, next, mode), experimental)]
pub struct Arp {
    outputs: ArpOutputs,
    params: ArpParams,
    state: ArpState,
}

struct ArpState {
    next_trigger: SchmittTrigger,
    reset_trigger: SchmittTrigger,
    /// One per input lane, reading the matching gate lane.
    gate_triggers: [SchmittTrigger; PORT_MAX_LANES],
    /// The step the next trigger plays, below the pattern's period once
    /// wrapped; the pattern can shrink under it, so it wraps when read.
    pos: usize,
    /// Whether a step has played since the pattern last restarted. Until one
    /// has, the output shows the note the first step will play.
    played: bool,
    /// The note last played, counting up from the lowest, which `randomOther`
    /// skips.
    last: Option<usize>,
    holding: bool,
    rng: LcgRng,
    /// The `seed` the RNG last restarted from; `None` until the first sample.
    seeded_with: Option<u32>,
    pitch: f32,
}

impl Default for ArpState {
    fn default() -> Self {
        Self {
            next_trigger: SchmittTrigger::default(),
            reset_trigger: SchmittTrigger::default(),
            gate_triggers: [SchmittTrigger::default(); PORT_MAX_LANES],
            pos: 0,
            played: false,
            last: None,
            holding: false,
            rng: LcgRng::default(),
            seeded_with: None,
            pitch: 0.0,
        }
    }
}

message_handlers!(impl Arp {
    Clock(m) => Arp::on_clock_message,
});

impl Arp {
    fn on_clock_message(&mut self, m: &ClockMessages) -> Result<()> {
        if let ClockMessages::Start = m {
            self.restart();
        }
        Ok(())
    }

    /// Returns the pattern to its first step and the random modes to the
    /// start of their sequence.
    fn restart(&mut self) {
        let state = &mut self.state;
        state.pos = 0;
        state.played = false;
        state.last = None;
        state.rng.seed(u64::from(self.params.seed), 0);
        state.seeded_with = Some(self.params.seed);
    }

    /// Plays the next step over `count` expanded notes, returning which.
    fn advance(&mut self, count: usize) -> usize {
        let mode = self.params.mode;
        let state = &mut self.state;
        let pos = state.pos % period(mode, count);
        state.pos = pos + 1;
        match mode {
            ArpMode::Random => (state.rng.next_unit() * count as f32) as usize % count,
            ArpMode::RandomOther => match state.last {
                Some(last) if count > 1 && last < count => {
                    let pick = (state.rng.next_unit() * (count - 1) as f32) as usize % (count - 1);
                    if pick >= last { pick + 1 } else { pick }
                }
                _ => (state.rng.next_unit() * count as f32) as usize % count,
            },
            _ => note_index(mode, pos, count),
        }
    }

    fn update(&mut self, _sample_rate: f32) {
        if self.state.seeded_with != Some(self.params.seed) {
            self.restart();
        }

        let mut notes = [0.0; PORT_MAX_LANES];
        let held = held_notes(
            &self.params.input,
            self.params.gate.as_ref(),
            &mut self.state.gate_triggers,
            &mut notes,
        );
        let notes = &notes[..held];
        if self.state.holding && held == 0 {
            self.restart();
        }
        self.state.holding = held > 0;

        if let Some(reset) = &self.params.reset
            && self.state.reset_trigger.process(reset.get_value())
        {
            self.restart();
        }

        let stepped = self
            .state
            .next_trigger
            .process(self.params.next.get_value());
        if held > 0 {
            let count = held * self.params.octaves.clamp(1, MAX_OCTAVES) as usize;
            if stepped {
                let index = self.advance(count);
                self.state.last = Some(index);
                self.state.played = true;
                self.state.pitch = expanded(notes, index as i64);
            } else if !self.state.played {
                let first = note_index(self.params.mode, 0, count);
                self.state.pitch = expanded(notes, first as i64);
            }
        }

        self.outputs.output.set(0, self.state.pitch);
        self.outputs.gate.set(
            0,
            if held > 0 {
                GATE_HIGH_VOLTAGE
            } else {
                GATE_LOW_VOLTAGE
            },
        );
    }
}
