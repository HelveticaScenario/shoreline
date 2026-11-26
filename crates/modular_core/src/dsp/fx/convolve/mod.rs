//! `$convolve` — stereo convolution reverb that plays any input through an
//! impulse response loaded from a WAV file.
//!
//! `prepare_resources` shapes the response and builds its partition spectra
//! on the main thread, along with a spare set of runtime buffers sized for
//! it. The runtime buffers live in `state`, so a patch update carries the
//! tail across; `on_patch_update` swaps in the spare only when the carried
//! buffers no longer fit the response's layout.

use std::collections::HashMap;
use std::sync::Arc;

use deserr::Deserr;
use schemars::JsonSchema;

use self::engine::Convolver;
use self::prep::{IrShape, MAX_IR_SECONDS, PreparedIr};
use crate::Patch;
use crate::dsp::utils::sanitize;
use crate::module_docs::{DocExample, ModuleDocs};
use crate::param_errors::ModuleParamErrors;
use crate::poly::{PairSignal, PolyOutput};
use crate::reference_category::ReferenceCategory;
use crate::types::{CableSource, Connect, LaneExpansion, PreviousIds, Wav, WavData};

mod engine;
mod prep;

const MAX_PREDELAY_MS: f64 = 1000.0;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields, validate = convolve_validate_params -> ModuleParamErrors)]
struct ConvolveParams {
    #[input("signal to reverberate, kept in stereo; all lanes are mixed together", type = audio)]
    input: PairSignal,
    #[input("the WAV file holding the impulse response; a stereo file gives each side its own")]
    ir: Wav,
    #[input(
        "silence before the response starts, in milliseconds",
        range = (0.0, 1000.0)
    )]
    #[serde(default)]
    #[deserr(default)]
    predelay: f64,
    #[input(
        "how many seconds of the response to use, up to 20; the end fades out. Unset uses the whole file",
        range = (0.0, 20.0)
    )]
    #[serde(default)]
    #[deserr(default)]
    length: Option<f64>,
    #[input("plays the response backwards, so the tail swells up into each sound")]
    #[serde(default)]
    #[deserr(default)]
    reverse: bool,
    #[serde(skip)]
    #[deserr(skip)]
    #[schemars(skip)]
    prepared: Option<Prepared>,
}

fn convolve_validate_params(
    params: ConvolveParams,
    _location: deserr::ValuePointerRef,
) -> Result<ConvolveParams, ModuleParamErrors> {
    let mut err = ModuleParamErrors::default();
    if !params.predelay.is_finite() || !(0.0..=MAX_PREDELAY_MS).contains(&params.predelay) {
        err.add(
            "predelay".to_string(),
            format!("predelay must be between 0 and {MAX_PREDELAY_MS} milliseconds"),
        );
    }
    if let Some(length) = params.length
        && (!length.is_finite() || length <= 0.0 || length > MAX_IR_SECONDS)
    {
        err.add(
            "length".to_string(),
            format!("length must be more than 0 and at most {MAX_IR_SECONDS} seconds"),
        );
    }
    if err.is_empty() { Ok(params) } else { Err(err) }
}

/// The shaped response and a fresh set of runtime buffers that fit it,
/// both built on the main thread.
#[derive(Clone)]
struct Prepared {
    ir: Arc<PreparedIr>,
    spare: Convolver,
}

/// Holds no cables.
impl Connect for Prepared {
    fn apply_default_connections(&mut self) {}
    fn connect(&mut self, _patch: &Patch) {}
    fn collect_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn collect_lane_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn inject_index_ptr(&mut self, _ptr: *const std::cell::Cell<usize>) {}
    fn expand_lanes(&mut self, _expansion: &LaneExpansion) {}
    fn mark_glides(&mut self, _old: Option<&Self>, _generation: u64, _ids: &dyn PreviousIds) {}
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ConvolveOutputs {
    #[output("output", "stereo reverb, fully wet, as one stereo lane", type = cv, default)]
    sample: PolyOutput,
}

#[derive(Default)]
struct ConvolveState {
    engine: Convolver,
    /// Whether `engine` fits the prepared response. Settled in
    /// `on_patch_update`, after `state` is carried across.
    ready: bool,
}

const CONVOLVE_DOCS: ModuleDocs = ModuleDocs {
    summary: "Convolution reverb from a WAV",
    description: "Places the input in the space an impulse response recorded: a hall, a \
                  spring, a cabinet, or any sound at all, which smears the input across \
                  its shape. Responses are levelled so each file comes out about as loud as \
                  the input. Output is fully wet, so blend it with `.wet(mix)` or send to it \
                  from a bus.",
    categories: &[ReferenceCategory::Effect],
    sections: &[],
    examples: &[
        DocExample {
            title: "Keys in a hall",
            code: r#"
                keys: $saw('c3:m9')
                  .lpf('c5', 1)
                  .convolve('/wavs/hall.wav')
                  .wet(2)
            "#,
        },
        DocExample {
            title: "Reverse swell",
            code: r#"
                lead: $pulse($`c4 eb4 g4 bb4`)
                  .convolve('/wavs/hall.wav', {
                    reverse: true,
                    length: 1.5,
                  })
                  .wet(3)
            "#,
        },
    ],
};

#[module(
    name = "$convolve", stereo = stereo,
    docs = CONVOLVE_DOCS,
    lanes = 1,
    args(input, ir),
    has_prepare_resources,
    patch_update,
)]
pub struct Convolve {
    outputs: ConvolveOutputs,
    state: ConvolveState,
    params: ConvolveParams,
}

impl Convolve {
    fn update(&mut self, _sample_rate: f32) {
        let y = match &self.params.prepared {
            Some(prepared) if self.state.ready => self
                .state
                .engine
                .process(self.params.input.sum_sides(), &prepared.ir),
            _ => [0.0; 2],
        };
        self.outputs.sample.set(0, sanitize(y[0]));
        self.outputs.sample.set(1, sanitize(y[1]));
    }

    /// Shape the referenced WAV's response if it is in the cache snapshot.
    fn prepare_resources_impl(
        &mut self,
        wav_data: &HashMap<String, Arc<WavData>>,
        sample_rate: f32,
    ) {
        self.params.prepared = wav_data.get(self.params.ir.path()).map(|wav| {
            let shape = IrShape {
                predelay_ms: self.params.predelay,
                length_s: self.params.length,
                reverse: self.params.reverse,
            };
            let ir = PreparedIr::new(wav, sample_rate, &shape);
            let spare = Convolver::new(&ir);
            Prepared {
                ir: Arc::new(ir),
                spare,
            }
        });
    }
}

impl crate::types::PatchUpdateHandler for Convolve {
    fn on_patch_update(&mut self) {
        let Some(prepared) = self.params.prepared.as_mut() else {
            self.state.ready = false;
            return;
        };
        if !self.state.engine.fits(&prepared.ir) {
            // The carried buffers go to the params, which are dropped off the
            // audio thread with the rest of this module.
            std::mem::swap(&mut self.state.engine, &mut prepared.spare);
        }
        self.state.ready = self.state.engine.fits(&prepared.ir);
    }
}

message_handlers!(impl Convolve {});

#[cfg(test)]
mod tests;
