//! `$multimode` — one lane of Mutable Instruments Blades, modelled from its
//! published schematic (blades_v40).
//!
//! Signal path: drive VCA → zener-clamped transimpedance amp → clean/wavefolded
//! crossfade → 2164-based state-variable filter → LP/BP/HP morphing VCAs.
//! Every V2164 control port here is driven through a linearising servo or a
//! precision rectifier whose diode keeps the control voltage ≥ 0 V, so each
//! VCA's gain is clamped to at most unity except the drive VCA, which has no
//! such diode.

pub(crate) use modular_filters_fx_dsp::multimode::components;
mod controls;
pub(crate) use modular_filters_fx_dsp::multimode::curve;
pub(crate) use modular_filters_fx_dsp::multimode::drive;
mod group;
pub(crate) use modular_filters_fx_dsp::multimode::output;
pub(crate) use modular_filters_fx_dsp::multimode::simd;
pub(crate) use modular_filters_fx_dsp::multimode::svf;
pub(crate) use modular_filters_fx_dsp::multimode::vca;

use std::ops::Range;

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::rng::seed_base;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;

use controls::{ControlInputs, update_controls};
use group::{GroupOutputs, GroupState, Tables, Taps, process_block_group, process_group, step};
use simd::{HalfbandDown, SIMD_WIDTH, f32x4};

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount, BlockInputs)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct MultimodeParams {
    #[input("the sound to filter; DC-coupled, so CV passes too", type = audio)]
    input: PolySignal,
    #[input(
        "cutoff frequency; the top of the range sounds near 21 kHz",
        type = frequency,
        default = 0.0,
        range = (-10.08, 6.53),
    )]
    cutoff: PolySignal,
    #[input(
        "filter resonance; self-oscillates from about 4.3",
        type = control,
        default = 0.0,
        range = (0.0, ..),
        control_range = (0.0, 5.0),
    )]
    #[deserr(default)]
    resonance: Option<PolySignal>,
    #[input(
        "response: 0 lowpass, 2.5 bandpass, 5 highpass, crossfading between",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    mode: Option<PolySignal>,
    #[input(
        "input level into the clipper: 0 unity, 5 +18 dB, -5 silent; maxes out at +20 dB",
        type = control,
        default = 0.0,
        range = (-5.0, 5.7),
        control_range = (0.0, 5.0),
    )]
    #[deserr(default)]
    drive: Option<PolySignal>,
    #[input(
        "drive character: 0 soft clipping, 5 two-stage wavefolder",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    fold: Option<PolySignal>,
    #[input(
        "run at twice the engine rate: less aliasing from clipping, folding and self-oscillation, and a truer highpass at high cutoffs; false costs less CPU"
    )]
    #[serde(default = "modular_dsp_common::utils::default_true")]
    #[deserr(default = modular_dsp_common::utils::default_true())]
    high_res: bool,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct MultimodeOutputs {
    #[output("morph", "response selected by mode", type = cv, default, range = (-10.0, 10.0))]
    sample: PolyOutput,
    #[output("lp", "lowpass, the output at mode 0", type = cv, range = (-10.0, 10.0))]
    lp: PolyOutput,
    #[output("bp", "bandpass, the output near mode 2.5", type = cv, range = (-10.0, 10.0))]
    bp: PolyOutput,
    #[output("hp", "highpass, the output at mode 5", type = cv, range = (-10.0, 10.0))]
    hp: PolyOutput,
}

const MULTIMODE_DOCS: ModuleDocs = ModuleDocs {
    summary: "Blades-style multimode filter",
    description: "A circuit model of one lane of Mutable Instruments Blades: a filter that \
                  morphs from lowpass through bandpass to highpass, after a drive stage that \
                  soft-clips or wavefolds. It self-oscillates into a sine, takes audio-rate \
                  cutoff modulation for FM, and is DC-coupled, so it can shape CV too.",
    categories: &[ReferenceCategory::Filter, ReferenceCategory::Distortion],
    sections: &[],
    examples: &[
        DocExample {
            title: "Resonant sweep morphing from lowpass to highpass",
            code: r#"
                bass: $saw('c2').multimode(
                  $sine('0.1hz').range(-1, 2),
                  3.8,
                  $sine('0.07hz').range(0, 5),
                )
            "#,
        },
        DocExample {
            title: "Wavefolded sine",
            code: r#"
                keys: $sine('c3').multimode('c6', 1, 0, {
                  drive: 3,
                  fold: 3,
                })
            "#,
        },
        DocExample {
            title: "Self-oscillating sine at A3",
            code: "multimode: $multimode(0, 'a3', 5)",
        },
    ],
};

#[module(
    name = "$multimode",
    docs = MULTIMODE_DOCS,
    args(input, cutoff, resonance, mode),
    has_init,
    patch_update,
    block
)]
pub struct Multimode {
    outputs: MultimodeOutputs,
    state: MultimodeState,
    lane_state: Box<[GroupState]>,
    params: MultimodeParams,
}

#[derive(Default)]
struct MultimodeState {
    sample_rate: f32,
    /// Lane count the groups' elements were last set up for, counting
    /// sides, and the channels per lane.
    lanes: usize,
    channels: usize,
}

/// `read(lane)` for the first `active` lanes from `base`, 0 for dead
/// elements.
#[inline]
fn elements(base: usize, active: usize, read: impl Fn(usize) -> f32) -> [f32; SIMD_WIDTH] {
    std::array::from_fn(|element| {
        if element < active {
            read(base + element)
        } else {
            0.0
        }
    })
}

impl Multimode {
    fn init(&mut self, sample_rate: f32) {
        components::prime();
        drive::prime();
        output::prime();
        self.state.sample_rate = sample_rate;
        let base = seed_base(self);
        for (group, state) in self.lane_state.iter_mut().enumerate() {
            for (element, noise) in state.noise.iter_mut().enumerate() {
                noise.seed(base, group * SIMD_WIDTH + element);
            }
        }
    }

    fn taps(&self) -> Taps {
        let c = self.connected();
        [c.sample, c.lp, c.bp, c.hp]
    }

    fn core_rate(&self) -> f32 {
        if self.params.high_res {
            2.0 * self.state.sample_rate
        } else {
            self.state.sample_rate
        }
    }

    fn update(&mut self, _sample_rate: f32) {
        let lanes = self.lane_count();
        let (rate, high_res) = (self.core_rate(), self.params.high_res);
        let tables = Tables::get();
        let taps = self.taps();
        let (p, outputs) = (&self.params, &mut self.outputs);
        let write =
            |outputs: &mut MultimodeOutputs, base: usize, active: usize, out: GroupOutputs| {
                let ports = [
                    &mut outputs.sample,
                    &mut outputs.lp,
                    &mut outputs.bp,
                    &mut outputs.hp,
                ];
                for ((port, values), _) in
                    ports.into_iter().zip(out).zip(taps).filter(|(_, tap)| *tap)
                {
                    for (element, &value) in values.iter().take(active).enumerate() {
                        port.set(base + element, value);
                    }
                }
            };
        // A single lane runs on element 0 alone, without three dead elements.
        if lanes == 1 {
            let state = &mut self.lane_state[0];
            update_controls::<f32>(&mut state.controls, &ControlInputs::read(p, 0, 1), 1, rate);
            let input = elements(0, 1, |lane| p.input.get_value(lane));
            let out = step::<f32>(state, input, 1, high_res, tables, taps);
            write(outputs, 0, 1, out);
            return;
        }
        for (group, state) in self
            .lane_state
            .iter_mut()
            .take(lanes.div_ceil(SIMD_WIDTH))
            .enumerate()
        {
            let base = group * SIMD_WIDTH;
            let active = (lanes - base).min(SIMD_WIDTH);
            let controls = ControlInputs::read(p, base, active);
            let input = elements(base, active, |lane| p.input.get_value(lane));
            let group = (active, high_res, rate, tables, taps);
            // A group's one live lane runs on element 0 as well.
            let out = if active == 1 {
                process_group::<f32>(state, &controls, input, group)
            } else {
                process_group::<f32x4>(state, &controls, input, group)
            };
            write(outputs, base, active, out);
        }
    }

    fn process_block(
        &mut self,
        outputs: &mut MultimodeBlockOutputs,
        range: Range<usize>,
        _sample_rate: f32,
    ) -> Option<()> {
        let lanes = self.lane_count();
        let (rate, high_res) = (self.core_rate(), self.params.high_res);
        let tables = Tables::get();
        let taps = self.taps();
        let mut scratch = Default::default();
        let inputs = self
            .params
            .block_inputs(range.clone(), lanes, &mut scratch)?;
        for (group, state) in self
            .lane_state
            .iter_mut()
            .take(lanes.div_ceil(SIMD_WIDTH))
            .enumerate()
        {
            let base = group * SIMD_WIDTH;
            let active = (lanes - base).min(SIMD_WIDTH);
            let group = (base, active, high_res, rate, tables, taps);
            // A group's one live lane runs on element 0, as in `update`.
            if active == 1 {
                process_block_group::<f32>(state, &inputs, outputs, range.clone(), group);
            } else {
                process_block_group::<f32x4>(state, &inputs, outputs, range.clone(), group);
            }
        }
        Some(())
    }
}

impl modular_runtime::types::PatchUpdateHandler for Multimode {
    fn on_patch_update(&mut self) {
        let rate = self.core_rate();
        let (mut old, lanes) = (self.state.lanes, self.lane_count());
        // Each group holds four sides, so when the channels per lane change
        // the groups no longer line up with their lanes: every lane starts
        // from rest, as in a fresh module.
        if self.state.channels != self._channels {
            old = 0;
            self.state.channels = self._channels;
        }
        let groups = lanes.div_ceil(SIMD_WIDTH);
        for group in self.lane_state.iter_mut().take(groups) {
            group.configure(rate);
        }
        // A group with one live lane keeps that lane's four output
        // downsamplers in one downsampler's elements; a group moving between one
        // live lane and several transposes them. A group that comes back
        // with one live lane starts all four from rest, since clearing its
        // element alone would leave the other three outputs' history.
        let live =
            |count: usize, group: usize| count.saturating_sub(group * SIMD_WIDTH).min(SIMD_WIDTH);
        for (group, state) in self.lane_state.iter_mut().enumerate() {
            let (before, after) = (live(old, group), live(lanes, group));
            if before != 0 && after != 0 && (before == 1) != (after == 1) {
                HalfbandDown::transpose(&mut state.down);
            } else if before == 0 && after == 1 {
                state.down = Default::default();
            }
        }
        // Lanes new to this patch start from rest, as they would in a fresh
        // module, rather than from an element that ran dead before.
        for lane in old.min(lanes)..lanes {
            self.lane_state[lane / SIMD_WIDTH].clear_element(lane % SIMD_WIDTH);
        }
        // A new lane count changes which elements are dead; recomputing every
        // law sets them to follow element 0 again.
        if old != lanes {
            for group in self.lane_state.iter_mut().take(groups) {
                group.controls.clear();
            }
        }
        self.state.lanes = lanes;
    }
}

message_handlers!(impl Multimode {});

#[cfg(test)]
mod tests;
