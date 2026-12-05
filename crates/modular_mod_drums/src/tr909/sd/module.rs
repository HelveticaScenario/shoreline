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
struct Sd909Params {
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
        "pitch; stock is ≈148 Hz",
        type = pitch,
        default = -0.8243,
    )]
    #[deserr(default)]
    freq: Option<PolySignal>,
    #[input(
        "how long the noise rings on, from a short snap to a long hiss",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    tone: Option<PolySignal>,
    #[input(
        "how loud the noise is",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    snappy: Option<PolySignal>,
    #[input(
        "start every hit from rest, fading out one still sounding over 2 ms; off, each hit builds on the last, as on the 909"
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
struct Sd909Outputs {
    #[output("output", "drum output; an unaccented hit peaks near ±5 V", type = cv, default, range = (-10.0, 10.0))]
    sample: PolyOutput,
}

const SD909_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-909 snare drum",
    description: "The 909's snare: a drum tone that bends up at the strike under a burst \
                  of noise, which `tone` stretches from a tight crack to a long hiss.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[
        DocExample {
            title: "Backbeat doubled on four",
            code: r#"
                kick: $tr909.kick($`c*4`)
                snare: $tr909.snare($`~ c ~ [c c]`, { snappy: 4 })
            "#,
        },
        DocExample {
            title: "Build-up roll",
            code: r#"
                const rise = {
                  playhead: $clock._playhead.mul(0.25),
                  wrap: false,
                }
                snare: $tr909.snare($`<c*4 c*8 c*16 c*32>`, {
                  accent: $keyframes([0, 5], rise),
                  freq: $keyframes(['150hz', '300hz'], rise),
                  tone: 1,
                  restart: true,
                })
            "#,
        },
    ],
};

#[module(
    name = "$tr909.snare",
    docs = SD909_DOCS,
    has_init,
    patch_update,
    args(trigger),
    block
)]
pub(crate) struct Sd909 {
    outputs: Sd909Outputs,
    params: Sd909Params,
    state: SdState,
    lane_state: Box<[Lane]>,
}

#[derive(Default)]
struct SdState {
    hold: Hold<1, 3>,
    shared: SnareShared,
    groups: Groups<SnareDrum>,
}

#[derive(Clone, Copy, Default, SeedSide)]
struct Lane {
    voices: Voices<Snare>,
    #[seed_side(keep)]
    noise: Noise,
    rate: Cached<f32, f32>,
    /// C67's per-sample fall through the tone pot at its knob's travel.
    tone_fall: Cached<f32, f32>,
}

impl Sd909 {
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
            Live::or(&p.accent, Sd909Params::ACCENT_DEFAULT),
            Live::or(&p.freq, Sd909Params::FREQ_DEFAULT),
            Live::or(&p.tone, Sd909Params::TONE_DEFAULT),
            Live::or(&p.snappy, Sd909Params::SNAPPY_DEFAULT),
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
        outputs: &mut Sd909BlockOutputs,
        range: Range<usize>,
        _sample_rate: f32,
    ) -> Option<()> {
        let lanes = self.lane_count();
        self.state.hold.lay_out(lanes, self.channels());
        let p = &self.params;
        let mut scratch = Default::default();
        let Sd909ParamsBlockInputs {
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
    fn inputs(&self, lane_index: usize, lane: &mut Lane) -> (f32, SnareControls) {
        let tone_fall = lane
            .tone_fall
            .get(knob(self.tone.at(lane_index)), |k| self.sh.tone_fall(k));
        let controls = SnareControls {
            rate: lane.rate.get(self.freq.at(lane_index), |f| {
                (f - Sd909Params::FREQ_DEFAULT).exp2()
            }),
            tone_fall,
            snappy: SnareShared::snappy(knob(self.snappy.at(lane_index))),
            noise: lane.noise.next(self.sh.noise_rate),
        };
        (self.trigger.at(lane_index), controls)
    }
}

impl modular_runtime::types::PatchUpdateHandler for Sd909 {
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

message_handlers!(impl Sd909 {});
