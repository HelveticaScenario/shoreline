use std::ops::Range;

use super::*;
use crate::module_docs::{DocExample, ModuleDocs};
use crate::reference_category::ReferenceCategory;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount, BlockInputs)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct Cb808Params {
    #[input("rising edges strike the bell", type = trig)]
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
        "pitch of the lower tone, the higher one following; stock is 540 Hz against 800 Hz; its level shifts as you tune far from stock",
        type = pitch,
        default = 1.0454,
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
struct Cb808Outputs {
    #[output("output", "drum output; an unaccented hit peaks near ±5 V", type = cv, default, range = (-10.0, 10.0))]
    sample: PolyOutput,
}

const CB808_DOCS: ModuleDocs = ModuleDocs {
    summary: "TR-808 cowbell",
    description: "The 808's cowbell: two square waves through a band-pass filter, for \
                  its clanking, slightly sour tone.",
    categories: &[ReferenceCategory::Drum],
    sections: &[],
    examples: &[
        DocExample {
            title: "Cowbell riff",
            code: r#"
                kick: $tr808.kick($`c*4`)
                cowbell: $tr808.cowbell($`~ c ~ c c ~ c ~`)
            "#,
        },
        DocExample {
            title: "Tuned cowbell melody",
            code: r#"
                cowbell: $tr808.cowbell(bell := $`c5 ~ eb5 c5 ~ g4 ~ bb4`, {
                  freq: bell,
                })
            "#,
        },
    ],
};

#[module(
    name = "$tr808.cowbell",
    docs = CB808_DOCS,
    has_init,
    patch_update,
    args(trigger),
    block
)]
pub struct Cb808 {
    outputs: Cb808Outputs,
    params: Cb808Params,
    state: CbState,
    lane_state: Box<[Lane]>,
}

/// The cowbell's per-sample-rate constants and its held `freq`.
#[derive(Default)]
struct CbState {
    shared: BellShared,
    hold: Hold<1, 1>,
}

#[derive(Clone, Copy, Default, SeedSide)]
struct Lane {
    voices: Voices<Bell>,
    /// The oscillators' phases, in cycles.
    phases: [f32; 2],
    seeded: bool,
    /// Their steps per sample at the lane's `freq`, and the output gain
    /// levelling it.
    tuning: Cached<f32, ([f32; 2], f32)>,
}

impl Cb808 {
    fn init(&mut self, sample_rate: f32) {
        let sh = &mut self.state.shared;
        sh.timing = Timing::new(PULSE_SECS, sample_rate);
        sh.substeps = (CB_RATE / sample_rate).round().max(1.0) as u32;
        let rate = sample_rate * sh.substeps as f32;
        sh.dt = 1.0 / rate;
        let on = 1.0 / R_ON;
        sh.net = network().build(
            sh.dt,
            [
                Switch {
                    node: ENV,
                    other: GROUND,
                    g: 1.0 / R122,
                    volts: 0.0,
                },
                Switch {
                    node: VCA_A,
                    other: GROUND,
                    g: on,
                    volts: VCA_LOW,
                },
                Switch {
                    node: VCA_B,
                    other: GROUND,
                    g: on,
                    volts: VCA_LOW,
                },
            ],
        );
        sh.couple_coeff = one_pole_coeff(rc_hz(R117, C76), rate);
    }

    fn update(&mut self, sample_rate: f32) {
        let lanes = self.lane_count();
        self.state.hold.lay_out(lanes, self.channels());
        let p = &self.params;
        let inputs = [
            Live::new(&p.trigger),
            Live::or(&p.accent, Cb808Params::ACCENT_DEFAULT),
            Live::or(&p.freq, Cb808Params::FREQ_DEFAULT),
        ];
        let out = &mut self.outputs.sample;
        tick(
            &mut self.state,
            &mut self.lane_state[..lanes],
            p.restart,
            p.hold,
            sample_rate,
            inputs,
            |lane, v| out.set(lane, v),
        );
    }

    fn process_block(
        &mut self,
        outputs: &mut Cb808BlockOutputs,
        range: Range<usize>,
        sample_rate: f32,
    ) -> Option<()> {
        let lanes = self.lane_count();
        self.state.hold.lay_out(lanes, self.channels());
        let p = &self.params;
        let mut scratch = Default::default();
        let Cb808ParamsBlockInputs {
            trigger,
            accent,
            freq,
        } = p.block_inputs(range.clone(), lanes, &mut scratch)?;
        let lane_state = &mut self.lane_state[..lanes];
        each_slot(
            &mut outputs.sample,
            range,
            [trigger, accent, freq],
            |inputs, mut slot| {
                tick(
                    &mut self.state,
                    lane_state,
                    p.restart,
                    p.hold,
                    sample_rate,
                    inputs,
                    |lane, v| slot.set(lane, v),
                )
            },
        );
        Some(())
    }
}

/// Runs one sample of every lane on its `[trigger, accent, freq]`,
/// handing `out` each one's output.
#[inline(always)]
fn tick<I: Input>(
    state: &mut CbState,
    lanes: &mut [Lane],
    restart: bool,
    hold: bool,
    sample_rate: f32,
    [trigger, accent, freq]: [I; 3],
    mut out: impl FnMut(usize, f32),
) {
    let [freq] = state.hold.apply(hold, lanes.len(), [trigger], [freq]);
    let sh = &state.shared;
    for (lane, cs) in lanes.iter_mut().enumerate() {
        let (inc, level) = cs.tuning.get(freq.at(lane), |freq| {
            let r = voct_to_hz(freq) / COWBELL_HZ[0];
            let inc = COWBELL_HZ.map(|hz| hz * r / sample_rate);
            (inc, levels::COWBELL.gain(freq))
        });
        let phases = &mut cs.phases;
        let controls = BellControls {
            low: (phases[0], inc[0]),
            high: (phases[1], inc[1]),
        };
        let v = cs.voices.process(
            trigger.at(lane),
            accent,
            lane,
            restart,
            sh.timing.fade_samples,
            sh,
            &controls,
        );
        phases[0] = (phases[0] + inc[0]).fract();
        phases[1] = (phases[1] + inc[1]).fract();
        out(lane, rails(v * OUTPUT_GAIN * level));
    }
}

impl Lane {
    /// Starts the oscillators at random phases, as the 808's run freely from
    /// power-on, unless they already are.
    fn seed(&mut self, base: u64, stream: usize) {
        if self.seeded {
            return;
        }
        self.seeded = true;
        let mut rng = LcgRng::default();
        rng.seed(base, stream);
        self.phases = [rng.next_unit(), rng.next_unit()];
    }
}

impl crate::types::PatchUpdateHandler for Cb808 {
    fn on_patch_update(&mut self) {
        let base = seed_base(self);
        for (lane, cs) in self.lane_state.iter_mut().enumerate() {
            cs.seed(base, lane);
        }
    }
}

message_handlers!(impl Cb808 {});
