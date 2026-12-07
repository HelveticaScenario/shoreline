//! `$waveblend` — crossfades the waveforms of two wavetables.
//!
//! Band-limiting is linear, so a crossfade of the two band-limited tables'
//! samples is exactly the band-limited crossfade of their waveforms: two table
//! reads per sample, nothing rebuilt as `crossfade` moves.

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
pub(crate) struct WaveblendParams {
    #[input("oscillator pitch", type = pitch)]
    pub(crate) pitch: PolySignal,
    #[input("wavetable WAV heard at `crossfade` 0")]
    pub(crate) wav_a: Wav,
    #[input("wavetable WAV heard at `crossfade` 5")]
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
        "mixes the wave of `wavA` into that of `wavB`",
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
struct WaveblendOutputs {
    #[output("output", "the blended oscillator", type = cv, default, range = (-5.0, 5.0))]
    sample: PolyOutput,
}

#[allow(private_interfaces)]
pub fn waveblend_derive_lane_count(params: &WaveblendParams) -> usize {
    let lanes = |signal: &Option<PolySignal>| signal.as_ref().map_or(0, |s| s.lanes());
    params
        .pitch
        .lanes()
        .max(lanes(&params.crossfade))
        .max(lanes(&params.position))
        .clamp(1, PORT_MAX_LANES)
}

const WAVEBLEND_DOCS: ModuleDocs = ModuleDocs {
    summary: "Crossfade of two wavetables",
    description: "Plays two wavetable WAVs at one pitch and phase and \
                  crossfades between their waves. Harmonics the two waves \
                  hold in opposite phase thin out midway; `$wavemorph` blends \
                  their spectra instead.",
    categories: &[ReferenceCategory::Oscillator],
    sections: &[],
    examples: &[DocExample {
        title: "Pulse into triangles",
        code: r#"
            const seq = $`c2 c3 eb2 g2`
            bass: $waveblend(
              seq,
              'builtin/tables/mi/pulse.wav',
              'builtin/tables/mi/triangles.wav',
              1,
              $perc(seq, { decay: 0.3 }),
            )
        "#,
    }],
};

#[module(
    name = "$waveblend", docs = WAVEBLEND_DOCS,
    lanes_derive = waveblend_derive_lane_count,
    args(pitch, wavA, wavB, position, crossfade),
    has_prepare_resources,
    patch_update,
    block,
    experimental,
)]
pub struct Waveblend {
    params: WaveblendParams,
    outputs: WaveblendOutputs,
    lane_state: Box<[PairLane]>,
}

impl Waveblend {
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
                    .value_or(lane, WaveblendParams::CROSSFADE_DEFAULT),
                p.position.value_or(lane, WaveblendParams::POSITION_DEFAULT),
                inv_sr,
            );
            self.outputs.sample.set(lane, sample);
        }
    }

    fn process_block(
        &mut self,
        outputs: &mut WaveblendBlockOutputs,
        range: Range<usize>,
        sample_rate: f32,
    ) -> Option<()> {
        let p = &self.params;
        let (a, b) = (playable(&p.prepared_a), playable(&p.prepared_b));
        let lanes = self.lane_count();
        let mut scratch = Default::default();
        let WaveblendParamsBlockInputs {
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
        p.prepared_a = prepare(&p.wav_a, wav_data, sample_rate, TableKind::Waveform);
        p.prepared_b = prepare(&p.wav_b, wav_data, sample_rate, TableKind::Waveform);
    }
}

impl modular_runtime::types::PatchUpdateHandler for Waveblend {
    fn on_patch_update(&mut self) {
        self.lane_state.iter_mut().for_each(PairLane::retune);
    }
}

message_handlers!(impl Waveblend {});
