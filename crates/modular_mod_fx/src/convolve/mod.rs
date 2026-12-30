//! `$convolve` — stereo convolution reverb that plays any input through an
//! impulse response loaded from a WAV file.
//!
//! `prepare_resources` shapes the response and builds its partition spectra
//! on the main thread, along with a fresh set of runtime buffers sized for
//! it. The runtime buffers live in `state`, so a patch update that keeps the
//! response carries its tail across. When the response changes,
//! `on_patch_update` sets the playing buffers ringing out with no further
//! input and starts the fresh ones, so the old tail decays under the new
//! response. Buffers leave `state` only into the params, which are dropped
//! off the audio thread.

use std::collections::HashMap;
use std::sync::Arc;

use deserr::Deserr;
use schemars::JsonSchema;

use self::engine::Convolver;
use self::prep::{IrShape, MAX_IR_SECONDS, PreparedIr};
use modular_dsp_common::utils::delay_line::DelayLine;
use modular_dsp_common::utils::sanitize;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::param_errors::ModuleParamErrors;
use modular_runtime::patch::Patch;
use modular_runtime::poly::{LaneSum, LaneSumExt, PairSignal, PolyOutput};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::{
    CableSource, Connect, LaneExpansion, PreviousIds, SwapGlide, Wav, WavData,
};

mod engine;
mod prep;

const MAX_PREDELAY_SECONDS: f32 = 1.0;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields, validate = convolve_validate_params -> ModuleParamErrors)]
struct ConvolveParams {
    #[input("signal to reverberate, kept in stereo; all lanes are mixed together", type = audio)]
    input: PairSignal,
    #[input("the audio file holding the impulse response; a stereo file gives each side its own")]
    ir: Wav,
    #[input(
        "gap before the reverb starts, in seconds",
        type = control,
        default = 0.0,
        range = (0.0, 1.0),
        fold,
    )]
    #[deserr(default)]
    predelay: Option<LaneSum>,
    #[input(
        "how many seconds of the response to use; the end fades out. Unset plays the whole file, or its first 20 seconds when longer",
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
    #[serde(skip)]
    #[deserr(skip)]
    #[schemars(skip)]
    retired: Retired,
}

fn convolve_validate_params(
    params: ConvolveParams,
    _location: deserr::ValuePointerRef,
) -> Result<ConvolveParams, ModuleParamErrors> {
    let mut err = ModuleParamErrors::default();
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

/// Responses ringing out at once after the response changes. A change while
/// every slot rings cuts the one nearest its end.
const TAILS: usize = 2;

/// A response ringing out after the module moved on from it.
#[derive(Clone)]
struct Tail {
    engine: Convolver,
    ir: Arc<PreparedIr>,
    /// Samples until it is silent.
    remaining: usize,
}

/// Tails `on_patch_update` takes out of `state`, held so they are dropped
/// off the audio thread with the params.
#[derive(Clone, Default)]
struct Retired([Option<Tail>; TAILS]);

/// Holds no cables.
impl Connect for Retired {
    fn apply_default_connections(&mut self) {}
    fn connect(&mut self, _patch: &Patch) {}
    fn collect_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn collect_lane_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn inject_index_ptr(&mut self, _ptr: *const std::cell::Cell<usize>) {}
    fn expand_lanes(&mut self, _expansion: &LaneExpansion) {}
    fn mark_glides(&mut self, _old: Option<&Self>, _generation: u64, _ids: &dyn PreviousIds) {}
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
    /// Per side, the input ahead of the convolution, holding up to
    /// [`MAX_PREDELAY_SECONDS`].
    predelay: [DelayLine; 2],
    predelay_glide: SwapGlide,
    /// Buffers for `current`, which takes the input.
    engine: Convolver,
    /// The response `engine` plays; None plays silence. Settled in
    /// `on_patch_update`, after `state` is carried across.
    current: Option<Arc<PreparedIr>>,
    tails: [Option<Tail>; TAILS],
}

const CONVOLVE_DOCS: ModuleDocs = ModuleDocs {
    summary: "Convolution reverb from a file",
    description: "Places the input in the space an impulse response recorded: one of the \
                  halls, rooms, plates and springs built in under `builtin/irs/`, or any \
                  sound at all, which smears the input across its shape. Responses are \
                  levelled so music comes out about 6 dB below the input. Output is \
                  fully wet, so blend it with `.wet(mix)` or send to it from a bus.",
    categories: &[ReferenceCategory::Effect],
    sections: &[],
    examples: &[
        DocExample {
            title: "Keys in a hall",
            code: r#"
                keys: $saw('c3:m9')
                  .lpf('c5', 1)
                  .convolve('builtin/irs/st-albans-lady-chapel.wav').wet(2)
            "#,
        },
        DocExample {
            title: "Reverse swell",
            code: r#"
                lead: $pulse($`c4 eb4 g4 bb4`)
                  .convolve('builtin/irs/york-minster.wav', {
                    reverse: true,
                    length: 1.5,
                  }).wet(3)
            "#,
        },
    ],
};

#[module(
    name = "$convolve", stereo = stereo,
    docs = CONVOLVE_DOCS,
    lanes = 1,
    args(input, ir),
    has_init,
    has_prepare_resources,
    patch_update,
)]
pub struct Convolve {
    outputs: ConvolveOutputs,
    state: ConvolveState,
    params: ConvolveParams,
}

impl Convolve {
    fn init(&mut self, sample_rate: f32) {
        let capacity = (MAX_PREDELAY_SECONDS * sample_rate).ceil() as usize;
        self.state.predelay = [DelayLine::new(capacity), DelayLine::new(capacity)];
    }

    fn update(&mut self, sample_rate: f32) {
        let delay = self
            .params
            .predelay
            .value_or(0.0)
            .clamp(0.0, MAX_PREDELAY_SECONDS)
            * sample_rate;
        self.state
            .predelay_glide
            .update(delay, self.params.predelay.glide_mark(), sample_rate);
        let delay = *self.state.predelay_glide;
        let input = self.params.input.sum_sides();
        let mut delayed = [0.0; 2];
        for ((line, x), y) in self.state.predelay.iter_mut().zip(input).zip(&mut delayed) {
            line.write(x);
            *y = line.read_linear(delay);
        }
        let mut y = match &self.state.current {
            Some(ir) => self.state.engine.process(delayed, ir),
            None => [0.0; 2],
        };
        for tail in self.state.tails.iter_mut().flatten() {
            if tail.remaining > 0 {
                tail.remaining -= 1;
                let [l, r] = tail.engine.process([0.0; 2], &tail.ir);
                y[0] += l;
                y[1] += r;
            }
        }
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
                length_s: self.params.length,
                reverse: self.params.reverse,
            };
            let ir = prep::shaped(wav, sample_rate, &shape);
            let spare = Convolver::new(&ir);
            Prepared { ir, spare }
        });
    }
}

impl modular_runtime::types::PatchUpdateHandler for Convolve {
    fn on_patch_update(&mut self) {
        let state = &mut self.state;
        let retired = &mut self.params.retired.0;
        // This runs on every patch update, also for unchanged params, so a
        // retired entry may already be filled; filling it again would drop
        // what it holds here.
        for (slot, out) in state.tails.iter_mut().zip(retired.iter_mut()) {
            if out.is_none() && slot.as_ref().is_some_and(|tail| tail.remaining == 0) {
                *out = slot.take();
            }
        }

        let prepared = self.params.prepared.as_mut();
        let key = prepared.as_ref().map(|p| p.ir.key);
        if key.is_some() && key == state.current.as_ref().map(|ir| ir.key) {
            return;
        }
        // The fresh buffers went to an earlier call on these params whose
        // state was then carried away: keep playing what plays.
        if prepared.as_ref().is_some_and(|p| p.spare.is_empty()) {
            return;
        }
        if state.current.is_some() {
            // A tail to cut goes to the params, so only a slot whose retired
            // entry is free can take the playing response; with none, it
            // keeps playing.
            let Some(slot) = state.tails.iter().position(Option::is_none).or_else(|| {
                (0..TAILS)
                    .filter(|&i| retired[i].is_none())
                    .min_by_key(|&i| state.tails[i].as_ref().map_or(0, |t| t.remaining))
            }) else {
                return;
            };
            // A free slot's retired entry may hold a finished tail moved there
            // above; only a cut tail goes in, and only to a free entry.
            if let Some(cut) = state.tails[slot].take() {
                retired[slot] = Some(cut);
            }
            if let Some(ir) = state.current.take() {
                state.tails[slot] = Some(Tail {
                    engine: std::mem::take(&mut state.engine),
                    remaining: ir.len,
                    ir,
                });
            }
        }
        if let Some(prepared) = prepared {
            // Swapped rather than assigned, so whatever `engine` held goes
            // to the params instead of being dropped here.
            std::mem::swap(&mut state.engine, &mut prepared.spare);
            state.current = Some(Arc::clone(&prepared.ir));
        }
    }
}

message_handlers!(impl Convolve {});

#[cfg(test)]
mod tests;
