use std::ops::Range;

use super::*;
use crate::input::{Held, Input, Live, each_slot};
use modular_drums_dsp::voice::rails;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;

/// Seeds each lane's noise from the module's [`seed_base`].
fn seed(base: u64, lanes: &mut [Lane]) {
    for (lane, cs) in lanes.iter_mut().enumerate() {
        cs.noise.seed(base, lane);
    }
}

/// The inputs every lane of a tom or conga reads.
struct TomInputs<'a, I> {
    parts: &'static Parts,
    sh: &'a TomShared,
    trigger: I,
    freq: I,
    decay: I,
}

impl<I: Input> LaneInputs<TomDrum> for TomInputs<'_, I> {
    type Lane = Lane;

    fn voices(lane: &mut Lane) -> &mut Voices<Tom> {
        &mut lane.voices
    }

    #[inline(always)]
    fn inputs(&self, lane: usize, cs: &mut Lane) -> (f32, TomControls) {
        let network = cs.network.get(
            (self.freq.at(lane), self.decay.at(lane)),
            |(freq, decay)| Network::new(self.parts, freq, decay, self.sh.rest_hz),
        );
        let controls = TomControls {
            t: network.t,
            white: cs.noise.next(self.sh.noise_scale),
            level: network.level,
        };
        (self.trigger.at(lane), controls)
    }
}

/// Runs one sample of every lane of the drum built from `parts` on
/// its `[trigger, accent, freq, decay]`, handing `out` each one's
/// output.
#[inline(always)]
fn tick_tom_state<I: Input>(
    state: &mut TomState,
    parts: &'static Parts,
    lanes: &mut [Lane],
    restart: bool,
    hold: bool,
    [trigger, accent, freq, decay]: [I; 4],
    mut out: impl FnMut(usize, f32),
) {
    let [freq, decay] = state
        .hold
        .apply(hold, lanes.len(), [trigger], [freq, decay]);
    let trigger = Held::Live(trigger);
    let run = Run {
        accent,
        restart,
        fade_samples: state.shared.timing.fade_samples,
        shared: &state.shared,
    };
    let inputs = TomInputs {
        parts,
        sh: &state.shared,
        trigger,
        freq,
        decay,
    };
    state.groups.run(&inputs, lanes, &run, |lane, v| {
        out(lane, rails(v * parts.gain))
    });
}

macro_rules! tom_module {
    (
        docs = $docs:path,
        name = $name:literal,
        ident = $Struct:ident,
        parts = $parts:ident,
        freq = $freq:literal,
        freq_doc = $freq_doc:literal,
        decay_doc = $decay_doc:literal $(,)?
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
                    "how hard the hit lands, read at each strike: up to twice as loud at 5 V, starting sharper",
                    type = control,
                    default = 0.0,
                    range = (0.0, 5.0),
                )]
                #[deserr(default)]
                accent: Option<PolySignal>,
                #[input($freq_doc, type = pitch, default = $freq)]
                #[deserr(default)]
                freq: Option<PolySignal>,
                #[input($decay_doc, type = control, default = 2.5, range = (0.0, 5.0))]
                #[deserr(default)]
                decay: Option<PolySignal>,
                #[input(
                    "start every hit from rest, fading out one still sounding over 2 ms; off, each hit builds on the last, as on the 808",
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
                    self.state.shared.init(&$parts, sample_rate);
                    self.state.groups = Groups::new();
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
                    tick_tom_state(
                        &mut self.state,
                        &$parts,
                        &mut self.lane_state[..lanes],
                        p.restart,
                        p.hold,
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
                            tick_tom_state(
                                &mut self.state,
                                &$parts,
                                lane_state,
                                p.restart,
                                p.hold,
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

const LT808_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-808 low tom",
    description: "The 808's low tom: a round, low ring that starts sharp and settles in \
                  pitch, over a soft puff of noise.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Booming tom groove",
        code: r#"lowTom: $tr808.lowTom($`x(3,8)`, { decay: 4 })"#,
    }],
};

tom_module! {
    docs = LT808_DOCS,
    name = "$tr808.lowTom",
    ident = Lt808,
    parts = LT,
    freq = -1.5959,
    freq_doc = "pitch; stock is ≈87 Hz; its level shifts as you tune far from stock",
    decay_doc = "how long the drum rings, from ≈0.21 s to ≈1.9 s; ≈0.63 s at 2.5, as on the 808",
}

const MT808_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-808 mid tom",
    description: "The 808's mid tom: a round ring that starts sharp and settles in \
                  pitch, over a soft puff of noise.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Tom fill",
        code: r#"
            highTom: $tr808.highTom($`~ ~ ~ ~ x x ~ ~`)
            midTom: $tr808.midTom($`~ ~ ~ ~ ~ ~ x ~`)
            lowTom: $tr808.lowTom($`~ ~ ~ ~ ~ ~ ~ x`)
        "#,
    }],
};

tom_module! {
    docs = MT808_DOCS,
    name = "$tr808.midTom",
    ident = Mt808,
    parts = MT,
    freq = -0.9623,
    freq_doc = "pitch; stock is ≈134 Hz; its level shifts as you tune far from stock",
    decay_doc = "how long the drum rings, from ≈0.13 s to ≈1.2 s; ≈0.4 s at 2.5, as on the 808",
}

const HT808_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-808 high tom",
    description: "The 808's high tom: a round, high ring that starts sharp and settles \
                  in pitch, over a soft puff of noise.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Tuned tom melody",
        code: r#"
            highTom: $tr808.highTom(toms := $`g3 ~ bb3 c4 ~ g3 f3 ~`, {
              freq: toms,
            })
        "#,
    }],
};

tom_module! {
    docs = HT808_DOCS,
    name = "$tr808.highTom",
    ident = Ht808,
    parts = HT,
    freq = -0.5216,
    freq_doc = "pitch; stock is ≈182 Hz; its level shifts as you tune far from stock",
    decay_doc = "how long the drum rings, from ≈0.1 s to ≈0.92 s; ≈0.31 s at 2.5, as on the 808",
}

const LC808_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-808 low conga",
    description: "The 808's low conga, the lowest of the three: a warm, hollow ring that \
                  starts sharp and settles in pitch.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Two-conga pattern",
        code: r#"
            lowConga: $tr808.lowConga($`~ ~ x ~ ~ x x ~`)
            highConga: $tr808.highConga($`x ~ ~ x ~ ~ ~ ~`)
        "#,
    }],
};

tom_module! {
    docs = LC808_DOCS,
    name = "$tr808.lowConga",
    ident = Lc808,
    parts = LC,
    freq = -0.4471,
    freq_doc = "pitch; stock is ≈192 Hz; its level shifts as you tune far from stock",
    decay_doc = "how long the drum rings, from ≈0.21 s to ≈1.9 s; ≈0.63 s at 2.5, as on the 808",
}

const MC808_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-808 mid conga",
    description: "The 808's mid conga, the middle of the three: a hollow, woody ring that \
                  starts sharp and settles in pitch.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Congas and claves",
        code: r#"
            midConga: $tr808.midConga($`x ~ x x ~ x ~ ~`)
            claves: $tr808.claves($`x(3,8)`)
        "#,
    }],
};

tom_module! {
    docs = MC808_DOCS,
    name = "$tr808.midConga",
    ident = Mc808,
    parts = MC,
    freq = 0.0792,
    freq_doc = "pitch; stock is ≈276 Hz; its level shifts as you tune far from stock",
    decay_doc = "how long the drum rings, from ≈0.1 s to ≈0.92 s; ≈0.31 s at 2.5, as on the 808",
}

const HC808_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-808 high conga",
    description: "The 808's high conga, the highest of the three: a bright, hollow ring \
                  that starts sharp and settles in pitch.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[DocExample {
        title: "Three-conga groove",
        code: r#"
            highConga: $tr808.highConga($`x ~ ~ x ~ ~ ~ ~`)
            midConga: $tr808.midConga($`~ ~ x ~ ~ x ~ ~`)
            lowConga: $tr808.lowConga($`~ ~ ~ ~ ~ ~ x x`)
        "#,
    }],
};

tom_module! {
    docs = HC808_DOCS,
    name = "$tr808.highConga",
    ident = Hc808,
    parts = HC,
    freq = 0.629,
    freq_doc = "pitch; stock is ≈405 Hz; its level shifts as you tune far from stock",
    decay_doc = "how long the drum rings, from ≈0.1 s to ≈0.92 s; ≈0.31 s at 2.5, as on the 808",
}
