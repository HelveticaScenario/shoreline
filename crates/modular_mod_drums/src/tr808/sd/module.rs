use std::ops::Range;

use super::*;
use crate::input::{Cached, Held, Hold, Input, Live, each_slot};
use modular_drums_dsp::voice::{knob, rails};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount, BlockInputs)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct Sd808Params {
    #[input("rising edges strike the drum", type = trig)]
    trigger: PolySignal,
    #[input(
        "how hard the hit lands, read at each strike: up to twice as loud at 5 V",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    accent: Option<PolySignal>,
    #[input(
        "blend from the low tone to the high one",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    tone: Option<PolySignal>,
    #[input(
        "how loud and long the noise rattles over the tones",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    snappy: Option<PolySignal>,
    #[input(
        "pitch of the low tone, the high one following; stock is ≈250 Hz; its level shifts as you tune far from stock",
        type = pitch,
        default = -0.0678,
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
struct Sd808Outputs {
    #[output("output", "drum output; an unaccented hit peaks near ±5 V", type = cv, default, range = (-10.0, 10.0))]
    sample: PolyOutput,
}

#[derive(Clone, Copy, Default, SeedSide)]
struct Lane {
    voices: Voices<Snare>,
    #[seed_side(keep)]
    noise: WhiteNoise,
    /// The resonators tuned for the lane's `freq`.
    tuning: Cached<f32, Tuning>,
}

const SD808_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-808 snare drum",
    description: "The 808's snare: two drum tones under a burst of bright noise, which \
                  `snappy` takes from a dull thump to a crisp, rattling snap.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Electro backbeat",
        code: r#"
            kick: $tr808.kick($`x(3,8)`, { decay: 3 })
            snare: $tr808.snare($`~ x ~ x`, { snappy: 4 })
        "#,
    }],
};

#[module(
    name = "$tr808.snare",
    docs = SD808_DOCS,
    has_init,
    patch_update,
    args(trigger),
    block
)]
pub(crate) struct Sd808 {
    outputs: Sd808Outputs,
    params: Sd808Params,
    state: SdState,
    lane_state: Box<[Lane]>,
}

/// The snare's per-sample-rate constants and its lane groups.
#[derive(Default)]
struct SdState {
    hold: Hold<1, 3>,
    shared: SnareShared,
    groups: Groups<SnareDrum>,
}

impl Sd808 {
    fn init(&mut self, sample_rate: f32) {
        self.state.groups = Groups::new();
        self.state.shared = SnareShared::new(sample_rate);
    }

    fn update(&mut self, _sample_rate: f32) {
        let lanes = self.lane_count();
        self.state.hold.lay_out(lanes, self.channels());
        let p = &self.params;
        let inputs = [
            Live::new(&p.trigger),
            Live::or(&p.accent, Sd808Params::ACCENT_DEFAULT),
            Live::or(&p.freq, Sd808Params::FREQ_DEFAULT),
            Live::or(&p.tone, Sd808Params::TONE_DEFAULT),
            Live::or(&p.snappy, Sd808Params::SNAPPY_DEFAULT),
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
        outputs: &mut Sd808BlockOutputs,
        range: Range<usize>,
        _sample_rate: f32,
    ) -> Option<()> {
        let lanes = self.lane_count();
        self.state.hold.lay_out(lanes, self.channels());
        let p = &self.params;
        let mut scratch = Default::default();
        let Sd808ParamsBlockInputs {
            trigger,
            accent,
            freq,
            tone,
            snappy,
        } = p.block_inputs(range.clone(), lanes, &mut scratch)?;
        let lane_state = &mut self.lane_state[..lanes];
        each_slot(
            &mut outputs.sample,
            range,
            [trigger, accent, freq, tone, snappy],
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

impl SdState {
    /// Runs one sample of every lane on its `[trigger, accent, freq, tone,
    /// snappy]`, handing `out` each one's output.
    #[inline(always)]
    fn tick<I: Input>(
        &mut self,
        lanes: &mut [Lane],
        restart: bool,
        hold: bool,
        [trigger, accent, freq, tone, snappy]: [I; 5],
        mut out: impl FnMut(usize, f32),
    ) {
        let [freq, tone, snappy] =
            self.hold
                .apply(hold, lanes.len(), [trigger], [freq, tone, snappy]);
        let trigger = Held::Live(trigger);
        let run = Run {
            accent,
            restart,
            fade_samples: self.shared.timing.fade_samples,
            shared: &self.shared,
        };
        let inputs = SdInputs {
            sh: &self.shared,
            trigger,
            freq,
            tone,
            snappy,
        };
        self.groups.run(&inputs, lanes, &run, |lane, v| {
            out(lane, rails(v * OUTPUT_GAIN))
        });
    }
}

/// The inputs every lane of the snare reads.
struct SdInputs<'a, I> {
    sh: &'a SnareShared,
    trigger: I,
    freq: I,
    tone: I,
    snappy: I,
}

impl<I: Input> LaneInputs<SnareDrum> for SdInputs<'_, I> {
    type Lane = Lane;

    fn voices(lane: &mut Lane) -> &mut Voices<Snare> {
        &mut lane.voices
    }

    #[inline(always)]
    fn inputs(&self, lane: usize, cs: &mut Lane) -> (f32, SnareControls) {
        let tuning = cs
            .tuning
            .get(self.freq.at(lane), |freq| Tuning::new(self.sh, freq));
        let controls = SnareControls {
            low: tuning.low,
            high: tuning.high,
            tone: knob(self.tone.at(lane)),
            snappy: knob(self.snappy.at(lane)),
            white: cs.noise.next(self.sh.noise_scale),
            level: tuning.level,
        };
        (self.trigger.at(lane), controls)
    }
}

impl modular_runtime::types::PatchUpdateHandler for Sd808 {
    fn on_patch_update(&mut self) {
        let base = seed_base(self);
        for (lane, cs) in self.lane_state.iter_mut().enumerate() {
            cs.noise.seed(base, lane);
        }
        let count = self.lane_count();
        self.state
            .groups
            .layout::<SdInputs<&[f32]>>(&mut self.lane_state, count, self._channels);
    }
}

message_handlers!(impl Sd808 {});
