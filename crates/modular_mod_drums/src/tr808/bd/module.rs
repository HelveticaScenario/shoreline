use std::ops::Range;

use super::*;
use crate::input::{Cached, Held, Hold, Input, Live, each_slot};
use modular_drums_dsp::voice::rails;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount, BlockInputs)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct Bd808Params {
    #[input("rising edges strike the drum", type = trig)]
    trigger: PolySignal,
    #[input(
        "how hard the hit lands, read at each strike: up to twice as loud at 5 V, with a deeper pitch drop",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    accent: Option<PolySignal>,
    #[input(
        "brightness of the attack, from a dull thud to a bright click",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    tone: Option<PolySignal>,
    #[input(
        "how long the drum rings, from ≈0.09 s to ≈3.8 s; ≈0.6 s at 2.5",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    decay: Option<PolySignal>,
    #[input(
        "pitch; stock is ≈49.5 Hz; its level shifts as you tune far from stock",
        type = pitch,
        default = -2.4035,
    )]
    #[deserr(default)]
    freq: Option<PolySignal>,
    #[input(
        "start every hit from rest, fading out one still sounding over 2 ms; off, each hit builds on the last, as on the 808"
    )]
    #[serde(default)]
    #[deserr(default)]
    restart: bool,
    #[input(
        "sample the controls on each strike and hold them until the next, as accent always is, so changes reach only the hits after them"
    )]
    #[serde(default)]
    #[deserr(default)]
    hold: bool,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Bd808Outputs {
    #[output("output", "drum output; an unaccented hit peaks near ±5 V", type = cv, default, range = (-10.0, 10.0))]
    sample: PolyOutput,
}

const BD808_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-808 bass drum",
    description: "The 808's deep, booming kick: a round, low ring with a click at the \
                  attack and a pitch that sighs down as it fades. Long decays turn it \
                  into a tuned sub bass. As on the 808, a hit that lands on a \
                  still-ringing one builds on it, so long decays at fast tempos swing in \
                  level from hit to hit.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[
        DocExample {
            title: "Booming four on the floor",
            code: "kick: $tr808.kick($`x*4`, { decay: 4 })",
        },
        DocExample {
            title: "Tuned 808 bassline",
            code: r#"
                kick: $tr808.kick(bass := $`g1 ~ ~ g1 ~ ~ bb1 c2`, {
                  freq: bass,
                  decay: 4.5,
                })
            "#,
        },
    ],
};

#[module(
    name = "$tr808.kick",
    docs = BD808_DOCS,
    has_init,
    patch_update,
    args(trigger),
    block
)]
pub(crate) struct Bd808 {
    outputs: Bd808Outputs,
    params: Bd808Params,
    state: BdState,
    lane_state: Box<[Lane]>,
}

/// The bass drum's per-sample-rate constants and its lane groups.
#[derive(Default)]
struct BdState {
    hold: Hold<1, 3>,
    shared: KickShared,
    groups: Groups<KickDrum>,
}

#[derive(Clone, Copy, Default, SeedSide)]
struct Lane {
    voices: Voices<Kick>,
    /// The bridged-T for the lane's `freq` and `decay`.
    network: Cached<(f32, f32), Network>,
    /// The tone low-pass coefficient for its `tone`.
    tone: Cached<f32, f32>,
}

impl Bd808 {
    fn init(&mut self, sample_rate: f32) {
        self.state.groups = Groups::new();
        self.state.shared = KickShared::new(sample_rate);
    }

    fn update(&mut self, _sample_rate: f32) {
        let lanes = self.lane_count();
        self.state.hold.lay_out(lanes, self.channels());
        let p = &self.params;
        let inputs = [
            Live::new(&p.trigger),
            Live::or(&p.accent, Bd808Params::ACCENT_DEFAULT),
            Live::or(&p.freq, Bd808Params::FREQ_DEFAULT),
            Live::or(&p.decay, Bd808Params::DECAY_DEFAULT),
            Live::or(&p.tone, Bd808Params::TONE_DEFAULT),
        ];
        let out = &mut self.outputs.sample;
        self.state.tick(
            &mut self.lane_state[..lanes],
            p.restart,
            p.hold,
            inputs,
            |lane, v| out.set(lane, v),
        );
    }

    fn process_block(
        &mut self,
        outputs: &mut Bd808BlockOutputs,
        range: Range<usize>,
        _sample_rate: f32,
    ) -> Option<()> {
        let lanes = self.lane_count();
        self.state.hold.lay_out(lanes, self.channels());
        let p = &self.params;
        let mut scratch = Default::default();
        let Bd808ParamsBlockInputs {
            trigger,
            accent,
            freq,
            decay,
            tone,
        } = p.block_inputs(range.clone(), lanes, &mut scratch)?;
        let lane_state = &mut self.lane_state[..lanes];
        each_slot(
            &mut outputs.sample,
            range,
            [trigger, accent, freq, decay, tone],
            |inputs, mut slot| {
                self.state
                    .tick(lane_state, p.restart, p.hold, inputs, |lane, v| {
                        slot.set(lane, v)
                    })
            },
        );
        Some(())
    }
}

impl BdState {
    /// Runs one sample of every lane on its `[trigger, accent, freq, decay,
    /// tone]`, handing `out` each one's output.
    #[inline(always)]
    fn tick<I: Input>(
        &mut self,
        lanes: &mut [Lane],
        restart: bool,
        hold: bool,
        [trigger, accent, freq, decay, tone]: [I; 5],
        mut out: impl FnMut(usize, f32),
    ) {
        let [freq, decay, tone] =
            self.hold
                .apply(hold, lanes.len(), [trigger], [freq, decay, tone]);
        let trigger = Held::Live(trigger);
        let run = Run {
            accent,
            restart,
            fade_samples: self.shared.timing.fade_samples,
            shared: &self.shared,
        };
        let inputs = BdInputs {
            sh: &self.shared,
            trigger,
            freq,
            decay,
            tone,
        };
        self.groups.run(&inputs, lanes, &run, |lane, v| {
            out(lane, rails(v * OUTPUT_GAIN))
        });
    }
}

/// The inputs every lane of the bass drum reads.
struct BdInputs<'a, I> {
    sh: &'a KickShared,
    trigger: I,
    freq: I,
    decay: I,
    tone: I,
}

impl<I: Input> LaneInputs<KickDrum> for BdInputs<'_, I> {
    type Lane = Lane;

    fn voices(lane: &mut Lane) -> &mut Voices<Kick> {
        &mut lane.voices
    }

    #[inline(always)]
    fn inputs(&self, lane: usize, cs: &mut Lane) -> (f32, KickControls) {
        let network = cs.network.get(
            (self.freq.at(lane), self.decay.at(lane)),
            |(freq, decay)| self.sh.network(freq, decay),
        );
        let tone_coeff = cs
            .tone
            .get(self.tone.at(lane), |tone| self.sh.tone_coeff(tone));
        let controls = KickControls {
            c: network.c,
            a: network.a,
            g: network.g,
            tone_coeff,
            level: network.level,
        };
        (self.trigger.at(lane), controls)
    }
}

impl modular_runtime::types::PatchUpdateHandler for Bd808 {
    fn on_patch_update(&mut self) {
        let count = self.lane_count();
        self.state
            .groups
            .layout::<BdInputs<&[f32]>>(&mut self.lane_state, count, self._channels);
    }
}

message_handlers!(impl Bd808 {});
