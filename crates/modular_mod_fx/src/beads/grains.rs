//! `$granular`: Beads' grain voices on a live input, one stereo lane per
//! input lane.

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::rng::{LcgRng, seed_base};
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::types::PatchUpdateHandler;

use super::chain::Media;
use super::fresh::FreshBuffers;
use super::grains_chain::{GrainsChain, GrainsVoice, sounding};
use super::player::{GrainParams, GrainTrigger};
use super::queue::TriggerQueue;
use super::resample::Resampler;
use super::voice::VoiceControls;
use super::wav_load::silent_buffer;
use super::{
    FULL_SCALE_VOLTS, GranularQuality, folded, grain_params, input_value, sides_match, unit,
};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct GranularParams {
    #[input(
        "signal to record; each lane gets its own voice",
        type = audio,
    )]
    input: PolySignal,
    #[input("starts a grain", type = trig)]
    #[deserr(default)]
    trigger: Option<PolySignal>,
    #[input(
        "while high, recording stops and grains keep playing the audio already held",
        type = gate,
    )]
    #[deserr(default)]
    freeze: Option<PolySignal>,
    #[input(
        "where grains start: 0 the most recent audio, 5 the oldest",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    time: Option<PolySignal>,
    #[input(
        "grain length: 0 shortest, 5 longest; negative values play the grains backwards",
        type = control,
        default = 2.75,
        range = (-5.0, 5.0),
    )]
    #[deserr(default)]
    size: Option<PolySignal>,
    #[input(
        "grain envelope: 0 square, 1.67 sharp attack, 3.33 smooth, 5 reverse swell",
        type = control,
        default = 3.33,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    shape: Option<PolySignal>,
    #[input(
        "grain pitch; grains keep the input's pitch when `freq` equals `rootFreq`",
        type = pitch,
        default = 0.0,
    )]
    #[deserr(default)]
    freq: Option<PolySignal>,
    #[input("pitch of the input, so `freq` plays in tune", type = pitch, default = 0.0)]
    #[deserr(default)]
    root_freq: Option<PolySignal>,
    #[input(
        "how far each grain lands at a random stereo position: 0 centred, 5 anywhere",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
        fold,
    )]
    #[deserr(default)]
    spread: Option<PolySignal>,
    #[input(
        "feeds the grains back into the recording, building dense washes",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    feedback: Option<PolySignal>,
    #[input(
        "dry/wet blend: 0 dry, 5 grains only",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    mix: Option<PolySignal>,
    #[input(
        "recording character: `'digital'` holds 4 s of audio, `'vintage'` 8 s, `'cleanTape'` 10.7 s, `'dirtyTape'` 16 s",
        default = "digital"
    )]
    #[serde(default)]
    #[deserr(default)]
    quality: GranularQuality,
    /// A silent recording buffer per voice at `quality`, made by `init`.
    #[serde(skip)]
    #[deserr(skip)]
    #[schemars(skip)]
    fresh: Option<FreshBuffers>,
    /// Whether each lane plays from its left voice alone, set by `init`.
    #[serde(skip)]
    #[deserr(skip)]
    #[schemars(skip)]
    mono: bool,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct GranularOutputs {
    #[output(
        "output",
        "each lane's grains and dry signal, in stereo",
        type = cv,
        default,
        range = (-5.0, 5.0),
    )]
    sample: PolyOutput,
}

#[derive(Default)]
struct GranularState {
    engine_sample_rate: f32,
    media: Media,
    chain: GrainsChain,
    resampler: Resampler,
    rng: LcgRng,
    /// Engine samples processed.
    sample: u64,
    pending: TriggerQueue,
}

const GRANULAR_DOCS: ModuleDocs = ModuleDocs {
    summary: "Live granular processor",
    description: "The granular processor from Mutable Instruments Beads: it records its input \
                  and plays it back as grains, one per trigger, for clouds, smears and stutters \
                  of live sound. Each lane records and plays in stereo. For grain-to-grain variation, modulate its settings with \
                  something sampled on the same trigger, such as `$sah`. Follow it with `$wowFlutter` and `$reverb` for the \
                  rest of Beads' sound.",
    categories: &[ReferenceCategory::Effect],
    sections: &[],
    examples: &[DocExample {
        title: "Chord cloud from a single saw",
        code: r#"
            keys: $granular($saw('a3'), grains := $pulse('8hz'), {
              time: $sah($noise('white').range(0, 2), grains),
              freq: $`[c4, e4, g4] [b3, d4, g4]`,
              rootFreq: 'a3',
              spread: 2,
              mix: 4,
            })
        "#,
    }],
};

#[module(
    name = "$granular", stereo = stereo,
    docs = GRANULAR_DOCS,
    has_init,
    patch_update,
    args(input, trigger)
)]
pub struct Granular {
    outputs: GranularOutputs,
    state: GranularState,
    params: GranularParams,
    /// One voice per side of each lane of the widest input. When both sides
    /// of every input match, the right voices idle without a recording.
    lane_state: Box<[GrainsVoice]>,
}

impl Granular {
    /// Allocate every voice and a fresh recording buffer for each, and
    /// configure for the initial quality. Until `on_patch_update` hands them
    /// their buffers, the voices share a silent one. Main thread.
    fn init(&mut self, sample_rate: f32) {
        let seed = seed_base(self);
        self.state.chain.allocate();
        let mono = sides_match(&self.params);
        self.params.mono = mono;
        let media = self.params.quality.media();
        let silence = silent_buffer(media);
        for voice in self.lane_state.iter_mut() {
            voice.allocate();
            voice.voice.granular.buffer = silence.clone();
        }
        self.params.fresh = Some(FreshBuffers::allocate_sounding(
            self.lane_state.len(),
            media,
            |v| mono && v % 2 == 1,
            &silence,
        ));
        let state = &mut self.state;
        state.engine_sample_rate = sample_rate;
        state.resampler.allocate(sample_rate);
        state.rng.seed(seed, 0);
        self.configure(media);
    }

    fn configure(&mut self, media: Media) {
        let state = &mut self.state;
        state.media = media;
        state.chain.configure(media, &mut self.lane_state);
        state
            .resampler
            .configure(state.engine_sample_rate, media.sample_rate());
        state.pending.clear();
    }

    fn voice_controls(params: &GranularParams, voice: usize) -> VoiceControls {
        VoiceControls {
            feedback: unit(params.feedback.value_or(voice, 0.0)),
            dry_wet: unit(params.mix.value_or(voice, 2.5)),
        }
    }

    fn update(&mut self, _sample_rate: f32) {
        let params = &self.params;
        let state = &mut self.state;
        let voices = &mut self.lane_state;

        let index = state.resampler.input_index();
        let converts = state.resampler.converts();
        let mono = params.mono;
        for (i, v) in sounding(voices, mono) {
            let onset = v.voice.sense(
                input_value(&params.input, i),
                converts,
                index,
                params.trigger.as_ref().map(|t| t.get_value(i)),
                params.freeze.as_ref().map(|f| f.get_value(i)),
            );
            if let Some(age) = onset {
                let p = params;
                let grain = GrainTrigger {
                    voice: i,
                    fractional_sample: 0.0,
                    params: GrainParams {
                        spread: unit(folded(&p.spread, i)),
                        ..grain_params(&p.time, &p.size, &p.shape, &p.freq, &p.root_freq, i)
                    },
                };
                state.pending.push(state.sample, age, grain);
            }
        }

        let GranularState {
            chain,
            resampler,
            rng,
            sample,
            pending,
            ..
        } = state;
        let now = *sample;
        *sample += 1;
        let delay = resampler.input_delay();
        let ratio = resampler.ratio();
        let mut controls = |i: usize| Self::voice_controls(params, i);

        let tap = resampler.tick(|inner, out_index| {
            if converts {
                for (_, v) in sounding(voices, mono) {
                    v.voice.input = inner.read(&v.voice.history);
                }
            }
            if !pending.is_empty() {
                pending.take_due(now, inner.ago, delay, ratio, |t| chain.offer(voices, t));
            }
            chain.process(voices, &mut controls, rng, out_index);
        });

        for (i, v) in voices.iter().enumerate() {
            self.outputs
                .sample
                .set(i, tap.read(&v.output) * FULL_SCALE_VOLTS);
        }
    }
}

impl PatchUpdateHandler for Granular {
    fn on_patch_update(&mut self) {
        // A quality change clears every voice, and a voice new to this
        // module still holds the silent stand-in: both take a fresh buffer,
        // which needs no clearing here. Other voices keep recording into
        // their own. A voice idle since the last update gives up its
        // recording; one still fading out keeps it until a later update. A
        // right voice that starts playing again becomes a copy of its left
        // voice, so it keeps the output it played while idle.
        let mono = self.params.mono;
        let was_mono = self.state.chain.mono();
        let was_idle = self.state.chain.left_only();
        let media = self.params.quality.media();
        let reconfigure = media != self.state.media;
        if let Some(fresh) = &mut self.params.fresh {
            for (i, v) in self.lane_state.iter_mut().enumerate() {
                let right = i % 2 == 1;
                if mono && right {
                    if was_idle {
                        fresh.release(i, &mut v.voice.granular.buffer);
                    }
                } else if fresh.hand_out(i, &mut v.voice.granular.buffer, reconfigure)
                    && !reconfigure
                    && !(was_mono && right)
                {
                    v.configure(media);
                }
            }
        }
        if reconfigure {
            self.configure(media);
        }
        if was_mono && !mono {
            self.state.pending.mirror_left_voices();
        }
        self.state.chain.set_mono(&mut self.lane_state, mono);
    }
}

message_handlers!(impl Granular {});

#[cfg(test)]
#[path = "tests_grains.rs"]
mod tests;
