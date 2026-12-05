use std::ops::Range;

use super::*;
use crate::input::{Cached, Held, Hold, Input, Live, each_slot};
use modular_drums_dsp::voice::{knob, rails};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;

#[derive(Default)]
struct TomState {
    hold: Hold<1, 2>,
    shared: TomShared,
    groups: Groups<TomDrum>,
}

#[derive(Clone, Copy, Default, SeedSide)]
struct Lane {
    voices: Voices<Tom>,
    #[seed_side(keep)]
    noise: Noise,
    rate: Cached<f32, f32>,
}

/// Sets up a tom of `parts` at `sample_rate`.
fn init(state: &mut TomState, parts: TomParts, sample_rate: f32) {
    state.groups = Groups::new();
    state.shared = TomShared::new(parts, sample_rate);
}

/// The inputs every tom reads.
struct TomInputs<I> {
    trigger: I,
    freq: I,
    decay: I,
    /// The stock pitch, V/Oct.
    stock: f32,
    noise_rate: f32,
}

impl<I: Input> LaneInputs<TomDrum> for TomInputs<I> {
    type Lane = Lane;

    fn voices(lane: &mut Lane) -> &mut Voices<Tom> {
        &mut lane.voices
    }

    #[inline(always)]
    fn inputs(&self, lane_index: usize, lane: &mut Lane) -> (f32, TomControls) {
        let controls = TomControls {
            rate: lane
                .rate
                .get(self.freq.at(lane_index), |f| (f - self.stock).exp2()),
            decay: TomShared::decay(knob(self.decay.at(lane_index))),
            noise: lane.noise.next(self.noise_rate),
        };
        (self.trigger.at(lane_index), controls)
    }
}

impl TomState {
    /// Runs one sample of every lane on its `[trigger, accent, freq,
    /// decay]`, with `stock` the tom's stock pitch, handing `out` each one's
    /// output.
    #[inline(always)]
    fn tick<I: Input>(
        &mut self,
        lanes: &mut [Lane],
        restart: bool,
        hold: bool,
        stock: f32,
        [trigger, accent, freq, decay]: [I; 4],
        mut out: impl FnMut(usize, f32),
    ) {
        let [freq, decay] = self.hold.apply(hold, lanes.len(), [trigger], [freq, decay]);
        let trigger = Held::Live(trigger);
        let run = Run {
            accent,
            restart,
            fade_samples: self.shared.timing.fade_samples,
            shared: &self.shared,
        };
        let inputs = TomInputs {
            trigger,
            freq,
            decay,
            stock,
            noise_rate: self.shared.noise_rate,
        };
        self.groups.run(&inputs, lanes, &run, |lane, v| {
            out(lane, rails(v * OUTPUT_GAIN))
        });
    }
}

/// Seeds each lane's noise from the module's [`seed_base`].
fn seed(base: u64, lanes: &mut [Lane]) {
    for (lane, cs) in lanes.iter_mut().enumerate() {
        cs.noise.seed(base, lane);
    }
}

macro_rules! tom_module {
    (
        docs = $docs:path,
        name = $name:literal,
        ident = $Struct:ident,
        parts = $parts:ident,
        freq = $freq:literal,
        freq_doc = $freq_doc:literal $(,)?
    ) => {
        paste::paste! {
            #[params]
            #[derive(Clone, Deserr, JsonSchema, Connect, LaneCount, BlockInputs)]
            #[serde(rename_all = "camelCase")]
            #[deserr(rename_all = camelCase, deny_unknown_fields)]
            struct [<$Struct Params>] {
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
                #[input($freq_doc, type = pitch, default = $freq)]
                #[deserr(default)]
                freq: Option<PolySignal>,
                #[input(
                    "how long the drum rings",
                    type = control,
                    default = 2.5,
                    range = (0.0, 5.0),
                )]
                #[deserr(default)]
                decay: Option<PolySignal>,
                #[input(
                    "start every hit from rest, fading out one still sounding over 2 ms; off, each hit builds on the last, as on the 909",
                )]
                #[serde(default)]
                #[deserr(default)]
                restart: bool,
                #[input(
                    "sample the controls on each strike and hold them until the next, as accent always is, so changes reach only the hits after them",
                )]
                #[serde(default)]
                #[deserr(default)]
                hold: bool,
            }

            #[derive(Outputs, JsonSchema)]
            #[serde(rename_all = "camelCase")]
            struct [<$Struct Outputs>] {
                #[output("output", "drum output; an unaccented hit peaks near ±5 V", type = cv, default, range = (-10.0, 10.0))]
                sample: PolyOutput,
            }

            #[module(name = $name, docs = $docs, has_init, patch_update, args(trigger), block)]
            pub(crate) struct $Struct {
                outputs: [<$Struct Outputs>],
                params: [<$Struct Params>],
                state: TomState,
                lane_state: Box<[Lane]>,
            }

            impl $Struct {
                fn init(&mut self, sample_rate: f32) {
                    init(&mut self.state, $parts, sample_rate);
                }

                fn update(&mut self, _sample_rate: f32) {
                    let lanes = self.lane_count();
                    self.state.hold.lay_out(lanes, self.channels());
                    let p = &self.params;
                    let inputs = [
                        Live::new(&p.trigger),
                        Live::or(&p.accent, [<$Struct Params>]::ACCENT_DEFAULT),
                        Live::or(&p.freq, [<$Struct Params>]::FREQ_DEFAULT),
                        Live::or(&p.decay, [<$Struct Params>]::DECAY_DEFAULT),
                    ];
                    let out = &mut self.outputs.sample;
                    self.state
                        .tick(
                            &mut self.lane_state[..lanes],
                            p.restart,
                            p.hold,
                            [<$Struct Params>]::FREQ_DEFAULT,
                            inputs,
                            |lane, v| out.set(lane, v),
                        );
                }

                fn process_block(
                    &mut self,
                    outputs: &mut [<$Struct BlockOutputs>],
                    range: Range<usize>,
                    _sample_rate: f32,
                ) -> Option<()> {
                    let lanes = self.lane_count();
                    self.state.hold.lay_out(lanes, self.channels());
                    let p = &self.params;
                    let mut scratch = Default::default();
                    let [<$Struct ParamsBlockInputs>] {
                        trigger,
                        accent,
                        freq,
                        decay,
                    } = p.block_inputs(range.clone(), lanes, &mut scratch)?;
                    let lane_state = &mut self.lane_state[..lanes];
                    each_slot(
                        &mut outputs.sample,
                        range,
                        [trigger, accent, freq, decay],
                        |inputs, mut slot| {
                            self.state
                                .tick(
                                    lane_state,
                                    p.restart,
                                    p.hold,
                                    [<$Struct Params>]::FREQ_DEFAULT,
                                    inputs,
                                    |lane, v| slot.set(lane, v),
                                )
                        },
                    );
                    Some(())
                }
            }

            impl modular_runtime::types::PatchUpdateHandler for $Struct {
                fn on_patch_update(&mut self) {
                    let base = seed_base(self);
                    seed(base, &mut self.lane_state);
                    let count = self.lane_count();
                    self.state
                        .groups
                        .layout::<TomInputs<&[f32]>>(&mut self.lane_state, count, self._channels);
                }
            }

            message_handlers!(impl $Struct {});
        }
    };
}

const LT909_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-909 low tom",
    description: "The 909's low tom: a deep tone that bends down from the strike and \
                  grows gritty as it fades, over a puff of noise.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Tom fill",
        code: r#"
            kick: $tr909.kick($`c*4`)
            highTom: $tr909.highTom($`~ ~ ~ ~ ~ ~ c c`)
            midTom: $tr909.midTom($`~ ~ ~ ~ ~ ~ ~ [c ~]`)
            lowTom: $tr909.lowTom($`~ ~ ~ ~ ~ ~ ~ [~ c]`)
        "#,
    }],
};

tom_module! {
    docs = LT909_DOCS,
    name = "$tr909.lowTom",
    ident = Lt909,
    parts = LOW,
    freq = -2.0993,
    freq_doc = "pitch; stock is ≈61 Hz",
}

const MT909_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-909 mid tom",
    description: "The 909's mid tom: a tone that bends down from the strike and grows \
                  gritty as it fades, pitched between the low and high toms.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Rolling tom groove",
        code: r#"
            kick: $tr909.kick($`c*4`)
            midTom: $tr909.midTom($`~ c ~ c c ~ ~ c`)
        "#,
    }],
};

tom_module! {
    docs = MT909_DOCS,
    name = "$tr909.midTom",
    ident = Mt909,
    parts = MID,
    freq = -1.8098,
    freq_doc = "pitch; stock is ≈75 Hz",
}

const HT909_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-909 high tom",
    description: "The 909's high tom: a tone that bends down from the strike and grows \
                  gritty as it fades, the highest and shortest of the three.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Tuned tom melody",
        code: r#"
            highTom: $tr909.highTom(toms := $`c3 ~ eb3 f3 ~ c3 bb2 ~`, {
              freq: toms,
            })
        "#,
    }],
};

tom_module! {
    docs = HT909_DOCS,
    name = "$tr909.highTom",
    ident = Ht909,
    parts = HIGH,
    freq = -1.5143,
    freq_doc = "pitch; stock is ≈92 Hz",
}
