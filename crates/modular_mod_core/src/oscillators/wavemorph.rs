//! `$wavemorph` — morphs between the harmonic spectra of two wavetables.
//!
//! On the main thread each file becomes a magnitude table
//! ([`TableKind::Magnitudes`]): every harmonic keeps its level and takes a
//! phase shared by every such table. With phases shared, a
//! linear crossfade of the two tables' samples is exactly a crossfade of their
//! harmonic levels, so `crossfade` morphs smoothly at audio rate with two
//! table reads and nothing rebuilt.

use deserr::Deserr;
use schemars::JsonSchema;
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

use crate::oscillators::{
    wave_pair::{PairLane, playable, prepare, render_slot},
    wavetable_prep::{SharedWavetable, TableKind},
};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::{
    poly::{PORT_MAX_LANES, PolyOutput, PolySignal, PolySignalExt},
    types::{Wav, WavData},
};

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount, BlockInputs)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase)]
#[deserr(deny_unknown_fields)]
pub(crate) struct WavemorphParams {
    #[input("oscillator pitch", type = pitch)]
    pub(crate) pitch: PolySignal,
    #[input("wavetable WAV heard at `crossfade` 0; only its harmonics' levels are kept")]
    pub(crate) wav_a: Wav,
    #[input("wavetable WAV heard at `crossfade` 5; only its harmonics' levels are kept")]
    pub(crate) wav_b: Wav,
    #[input(
        "which frame of each table plays: 0 the first, 5 the last, blending between neighbours",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    pub(crate) position: Option<PolySignal>,
    #[input(
        "morphs the harmonics of `wavA` into those of `wavB`",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    pub(crate) crossfade: Option<PolySignal>,
    #[serde(skip)]
    #[deserr(skip)]
    #[schemars(skip)]
    pub(crate) prepared_a: Option<SharedWavetable>,
    #[serde(skip)]
    #[deserr(skip)]
    #[schemars(skip)]
    pub(crate) prepared_b: Option<SharedWavetable>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct WavemorphOutputs {
    #[output("output", "the morphing oscillator", type = cv, default, range = (-5.0, 5.0))]
    sample: PolyOutput,
}

#[allow(private_interfaces)]
pub fn wavemorph_derive_lane_count(params: &WavemorphParams) -> usize {
    let lanes = |signal: &Option<PolySignal>| signal.as_ref().map_or(0, |s| s.lanes());
    params
        .pitch
        .lanes()
        .max(lanes(&params.crossfade))
        .max(lanes(&params.position))
        .clamp(1, PORT_MAX_LANES)
}

const WAVEMORPH_DOCS: ModuleDocs = ModuleDocs {
    summary: "Spectral morph of two wavetables",
    description: "Keeps how loud each harmonic is in two wavetable WAVs and \
                  morphs from one set of harmonic levels to the other, so the \
                  timbre changes without the hollow dip of mixing two waves. \
                  The waveshapes themselves are not kept, only their spectra.",
    categories: &[ReferenceCategory::Oscillator],
    sections: &[],
    examples: &[DocExample {
        title: "Organ into formants",
        code: r#"
            pad: $wavemorph(
              'c3:m7',
              'builtin/tables/mi/organ.wav',
              'builtin/tables/mi/formants.wav',
              2,
              $sine('0.1hz').range(0, 5),
            )
        "#,
    }],
};

#[module(
    name = "$wavemorph", docs = WAVEMORPH_DOCS,
    lanes_derive = wavemorph_derive_lane_count,
    args(pitch, wavA, wavB, position, crossfade),
    has_prepare_resources,
    patch_update,
    block,
    experimental,
)]
pub struct Wavemorph {
    params: WavemorphParams,
    outputs: WavemorphOutputs,
    lane_state: Box<[PairLane]>,
}

impl Wavemorph {
    fn update(&mut self, sample_rate: f32) {
        let p = &self.params;
        let (a, b) = (playable(&p.prepared_a), playable(&p.prepared_b));
        let inv_sr = 1.0 / sample_rate as f64;
        for (lane, state) in self.lane_state.iter_mut().enumerate() {
            let sample = state.step(
                a,
                b,
                p.pitch.get_value(lane),
                p.crossfade
                    .value_or(lane, WavemorphParams::CROSSFADE_DEFAULT),
                p.position.value_or(lane, WavemorphParams::POSITION_DEFAULT),
                inv_sr,
            );
            self.outputs.sample.set(lane, sample);
        }
    }

    fn process_block(
        &mut self,
        outputs: &mut WavemorphBlockOutputs,
        range: Range<usize>,
        sample_rate: f32,
    ) -> Option<()> {
        let p = &self.params;
        let (a, b) = (playable(&p.prepared_a), playable(&p.prepared_b));
        let lanes = self.lane_count();
        let mut scratch = Default::default();
        let WavemorphParamsBlockInputs {
            pitch,
            crossfade,
            position,
        } = p.block_inputs(range.clone(), lanes, &mut scratch)?;
        let inv_sr = 1.0 / sample_rate as f64;
        for i in range {
            render_slot(
                &mut self.lane_state,
                outputs.sample.slot_mut(i),
                a,
                b,
                pitch.row(i),
                crossfade.row(i),
                position.row(i),
                inv_sr,
            );
        }
        Some(())
    }

    fn prepare_resources_impl(
        &mut self,
        wav_data: &HashMap<String, Arc<WavData>>,
        sample_rate: f32,
    ) {
        let p = &mut self.params;
        p.prepared_a = prepare(&p.wav_a, wav_data, sample_rate, TableKind::Magnitudes);
        p.prepared_b = prepare(&p.wav_b, wav_data, sample_rate, TableKind::Magnitudes);
    }
}

impl modular_runtime::types::PatchUpdateHandler for Wavemorph {
    fn on_patch_update(&mut self) {
        self.lane_state.iter_mut().for_each(PairLane::retune);
    }
}

message_handlers!(impl Wavemorph {});
