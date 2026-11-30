mod dx7_voice;
pub(crate) use modular_mi_dsp::six_op::patch;
pub(crate) use modular_mi_dsp::six_op::pool;
pub(crate) use modular_mi_dsp::six_op::syx;
pub(crate) use modular_mi_dsp::six_op::voice;

pub use dx7_voice::Dx7Voice;
pub use syx::{SyxVoice, parse_syx};

use deserr::Deserr;
use schemars::JsonSchema;

use super::accent::{Accent, accent_boost, plaits_volts};
use crate::core::{phase::limit_frequency, random::Random};
use modular_dsp_common::utils::{
    SchmittTrigger,
    rng::{hash_bipolar, seed_base},
};
use modular_runtime::fm::{FmMode, apply_fm};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::{
    poly::{PolyOutput, PolySignal, PolySignalExt},
    types::{GlideMark, SwapGlide},
};

use pool::Pool;
use voice::Rates;

/// Plaits' output gain for this engine, at ±5 V full scale, after its
/// `SoftClip(x / 4)` output stage.
const OUTPUT_GAIN: f32 = -5.0;
/// The output level at full accent, which with Plaits' own response to
/// accent makes a fully accented note peak twice as high as an unaccented one.
const ACCENT_TRIM: f32 = 2.0;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct SixOpParams {
    #[input("the note's pitch", type = pitch)]
    freq: PolySignal,
    #[input(
        "the DX7 voice: a `.syx` file, then `#` and a voice name to pick one of several; a held note keeps its voice until the next note-on"
    )]
    voice: Dx7Voice,
    #[input(
        "holds the note: the envelopes attack and decay while high and release when it falls; a new note restarts them from where they are. Unpatched, the note sounds continuously and `envelope` scrubs through its envelopes",
        type = gate,
    )]
    #[deserr(default)]
    gate: Option<PolySignal>,
    #[input(
        "how many notes ring at once: a note beyond that fades out the oldest",
        range = (1, 8),
    )]
    #[serde(default = "default_voices")]
    #[deserr(default = default_voices())]
    voices: usize,
    #[input(
        "the level of the modulating operators: darker (0) to brighter and harsher (5)",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    brightness: Option<PolySignal>,
    #[input(
        "envelope speed, from snappy (0) to slow attacks and long tails (5), the release shortest around 1.5; unpatched gate, the point in the envelopes the note sits at",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    envelope: Option<PolySignal>,
    #[input(
        "how hard each note is played, read as the gate rises: up to twice as loud at 5 V, and brighter as the patch's velocity sensitivity sets; unpatched gate, raises the drone's level",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    accent: Option<PolySignal>,
    #[input(
        "frequency modulation: each volt adds the base frequency again (lin, throughZero) or an octave (exp); through-zero runs the operators backward",
        type = audio,
    )]
    #[deserr(default)]
    fm: Option<PolySignal>,
    #[input("how `fm` bends the frequency")]
    #[serde(default)]
    #[deserr(default)]
    fm_mode: FmMode,
}

fn default_voices() -> usize {
    2
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SixOpOutputs {
    #[output("output", "the FM voices; each unaccented note within ±5 V", type = cv, default, range = (-10.0, 10.0))]
    sample: PolyOutput,
}

const SIX_OP_DOCS: ModuleDocs = ModuleDocs {
    summary: "Six-operator DX7 FM voice",
    description: "Mutable Instruments Plaits' six-operator FM: the DX7's \
                  algorithms, envelopes and LFO playing any voice from a DX7 \
                  `.syx` file, for electric pianos, basses, bells and brass. \
                  Plaits' 96 voices are built in under `builtin/dx7/plaits/`. \
                  Leave `gate` unpatched for a drone whose `envelope` picks \
                  the moment in the note it holds.",
    categories: &[ReferenceCategory::Oscillator],
    sections: &[],
    examples: &[
        DocExample {
            title: "Electric piano",
            code: r#"
                melody: $mi.sixOp(
                  seq := $`c3 [eb3 g3] <bb3 f3> ~`,
                  'builtin/dx7/plaits/e-piano-1.syx',
                  {
                    gate: seq,
                  },
                )
            "#,
        },
        DocExample {
            title: "Frozen pad",
            code: r#"
                bass: $mi.sixOp('c2', 'builtin/dx7/plaits/m1-pads.syx', {
                  envelope: 3,
                })
            "#,
        },
    ],
};

#[module(name = "$mi.sixOp", docs = SIX_OP_DOCS, args(freq, voice), has_init, patch_update)]
pub struct SixOp {
    outputs: SixOpOutputs,
    state: SixOpState,
    lane_state: Box<[Lane]>,
    params: SixOpParams,
}

#[derive(Default)]
struct SixOpState {
    sample_rate: f32,
    inv_sample_rate: f32,
    rates: Rates,
}

impl SixOpState {
    fn new(sample_rate: f32) -> Self {
        Self {
            sample_rate,
            inv_sample_rate: 1.0 / sample_rate,
            rates: Rates::new(sample_rate),
        }
    }
}

/// The inputs for a sample, in volts, with the glide marks of the knobs that
/// glide.
struct Knobs {
    brightness: (f32, GlideMark),
    envelope: (f32, GlideMark),
    accent: (f32, GlideMark),
}

#[inline(always)]
fn knob(volts: f32) -> f32 {
    (volts * 0.2).clamp(0.0, 1.0)
}

/// One lane: Plaits' `SixOpEngine`, a sample at a time, with as many voices
/// as `voices` asks.
#[derive(Clone, Copy, SeedSide)]
struct Lane {
    pool: Pool,
    /// Whether the unpatched gate's drone has its voice.
    droning: bool,
    trigger: SchmittTrigger,
    gate: bool,
    /// The LFO's generator for sample-and-hold, as Plaits draws its global one.
    #[seed_side(keep)]
    random: Random,
    brightness: SwapGlide,
    envelope: SwapGlide,
    accent: SwapGlide,
    accent_state: Accent,
    /// The last finite brightness, envelope and accent, which a NaN or
    /// infinite knob holds.
    held: [f32; 3],
    /// Whether `random` has its per-instance seed. Transfers with the
    /// lane, so its LFOs stay continuous across patch updates.
    #[seed_side(keep)]
    seeded: bool,
}

impl Default for Lane {
    fn default() -> Self {
        Self {
            pool: Pool::default(),
            droning: false,
            trigger: SchmittTrigger::default(),
            gate: false,
            random: Random::new(0),
            brightness: SwapGlide::default(),
            envelope: SwapGlide::default(),
            accent: SwapGlide::default(),
            accent_state: Accent::default(),
            held: [
                SixOpParams::BRIGHTNESS_DEFAULT,
                SixOpParams::ENVELOPE_DEFAULT,
                plaits_volts(SixOpParams::ACCENT_DEFAULT),
            ],
            seeded: false,
        }
    }
}

impl Lane {
    /// One sample of the voices, each through Plaits' output stage, at
    /// `f0` cycles per sample, before the output gain. `gate` is `None` when
    /// unpatched, to scrub the envelopes. A note plays at the `level` it
    /// starts with; the unpatched gate's drone follows it.
    #[inline(always)]
    #[expect(clippy::too_many_arguments, reason = "one sample's inputs")]
    fn step(
        &mut self,
        f0: f32,
        knobs: Knobs,
        gate: Option<bool>,
        voice_param: &Dx7Voice,
        voices: usize,
        level: f32,
        state: &SixOpState,
    ) -> f32 {
        let sample_rate = state.sample_rate;
        let rates = &state.rates;
        let f0 = limit_frequency(f0, 0.5);
        let raw = [
            self.brightness
                .follow(knobs.brightness.0, knobs.brightness.1, sample_rate),
            self.envelope
                .follow(knobs.envelope.0, knobs.envelope.1, sample_rate),
            self.accent
                .follow(knobs.accent.0, knobs.accent.1, sample_rate),
        ];
        for (held, value) in self.held.iter_mut().zip(raw) {
            if value.is_finite() {
                *held = value;
            }
        }
        let (patch, id) = (voice_param.patch(), voice_param.id());
        let brightness = knob(self.held[0]);
        let envelope = knob(self.held[1]);
        let velocity = knob(self.held[2]);

        let pool = &mut self.pool;
        match gate {
            None => {
                if !self.droning {
                    pool.start_note(voices, level);
                    self.droning = true;
                }
                pool.set_level(level);
                // A gate patched again later starts from low, so its first
                // high starts a note.
                self.gate = false;
                // Plaits scrubs the LFO before the patch loads; it then
                // modulates with the loaded patch's depths.
                let active = pool.active();
                active
                    .lfo
                    .scrub(2.0 * sample_rate * envelope, &mut self.random);
                active.load_patch(patch, id, rates);
            }
            Some(high) => {
                self.droning = false;
                if high && !self.gate {
                    pool.start_note(voices, level);
                    let active = pool.active();
                    active.load_patch(patch, id, rates);
                    active.lfo.reset();
                }
                self.gate = high;
                pool.active().lfo.step(&mut self.random);
            }
        }
        let active = pool.active();
        let p = &mut active.parameters;
        p.sustain = gate.is_none();
        p.gate = gate == Some(true);
        p.f0 = f0;
        p.velocity = velocity;
        p.envelope_control = envelope;
        p.brightness = brightness;
        let (active_patch, active_lfo) = (active.patch_id(), active.lfo);
        active.set_modulations(&active_lfo);
        let random = &mut self.random;
        pool.for_each_other(|voice| {
            let p = &mut voice.parameters;
            p.brightness = brightness;
            p.sustain = false;
            p.gate = false;
            // A releasing voice of another patch runs its own LFO.
            if voice.patch_id() == active_patch {
                voice.set_modulations(&active_lfo);
            } else {
                voice.lfo.step(random);
                let lfo = voice.lfo;
                voice.set_modulations(&lfo);
            }
        });
        pool.render(rates).clamp(-ACCENT_TRIM, ACCENT_TRIM)
    }
}

impl SixOp {
    fn init(&mut self, sample_rate: f32) {
        self.state = SixOpState::new(sample_rate);
    }

    fn update(&mut self, _sample_rate: f32) {
        let lanes = self.lane_count();
        let p = &self.params;
        for (lane_index, lane) in self.lane_state[..lanes].iter_mut().enumerate() {
            let f0 = apply_fm(
                p.freq.get_value(lane_index),
                p.fm.value_or(lane_index, SixOpParams::FM_DEFAULT),
                p.fm_mode,
            ) * self.state.inv_sample_rate;
            let gate_volts = p.gate.as_ref().map(|g| g.get_value(lane_index));
            let gate = gate_volts.map(|volts| lane.trigger.process_with_edge(volts).0);
            let accent = (
                p.accent.value_or(lane_index, SixOpParams::ACCENT_DEFAULT),
                p.accent.glide_mark(lane_index),
            );
            let mark = accent.1;
            let accent = lane
                .accent_state
                .read(accent, gate_volts, self.state.sample_rate);
            let knobs = Knobs {
                brightness: (
                    p.brightness
                        .value_or(lane_index, SixOpParams::BRIGHTNESS_DEFAULT),
                    p.brightness.glide_mark(lane_index),
                ),
                envelope: (
                    p.envelope
                        .value_or(lane_index, SixOpParams::ENVELOPE_DEFAULT),
                    p.envelope.glide_mark(lane_index),
                ),
                accent: (plaits_volts(accent), mark),
            };
            let level = 1.0 + accent_boost(accent, ACCENT_TRIM);
            let out = lane.step(f0, knobs, gate, &p.voice, p.voices, level, &self.state);
            self.outputs.sample.set(lane_index, OUTPUT_GAIN * out);
        }
    }
}

impl modular_runtime::types::PatchUpdateHandler for SixOp {
    /// Seeds the LFO generators of lanes that have none yet. Runs here,
    /// not in `init`, because `init` runs in a stack slot that consecutive
    /// constructions share, so every instance would draw the same values.
    fn on_patch_update(&mut self) {
        let base = seed_base(self);
        for (lane_index, lane) in self.lane_state.iter_mut().enumerate() {
            if !lane.seeded {
                let unit = (hash_bipolar(base, lane_index as u64) + 1.0) * 0.5;
                lane.random = Random::new((unit * f64::from(u32::MAX)) as u32);
                lane.seeded = true;
            }
        }
    }
}

message_handlers!(impl SixOp {});

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "../../../modular_mi_dsp/tests/plaits_voices/mod.rs"]
pub(crate) mod plaits_voices;
