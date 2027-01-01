//! Looping playback of the decoded audio tracks of one or more media files, one
//! after another, for the `.audio` of `$v.video` and `$v.videoPlaylist`.

use std::hash::{DefaultHasher, Hash, Hasher};

use deserr::Deserr;
use schemars::JsonSchema;

use modular_runtime::module_docs::ModuleDocs;
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::{
    Wav,
    param_errors::ModuleParamErrors,
    poly::{PORT_MAX_LANES, PolyOutput},
    types::hermite_clamped,
};

/// Output width follows the widest audio track, capped at the port-wide lane limit.
fn media_audio_derive_lane_count(params: &MediaAudioParams) -> usize {
    params
        .files
        .iter()
        .map(Wav::lanes)
        .max()
        .unwrap_or(1)
        .clamp(1, PORT_MAX_LANES)
}

fn default_speed() -> f64 {
    1.0
}

/// Fastest playback rate; matches the video element's.
const MAX_SPEED: f64 = 16.0;

/// Fade at each end of the loop, in seconds, that keeps the loop point from clicking.
const EDGE_FADE_SECONDS: f64 = 0.001;

/// Longest wait for a report of the picture, in seconds, before the sound plays
/// on by itself. The picture sends none while its window is hidden.
const PICTURE_TIMEOUT_SECONDS: f32 = 1.0;

/// Longest wait for the first report, in seconds. The picture sends it once its
/// file has loaded and the shader has compiled.
const FIRST_PICTURE_TIMEOUT_SECONDS: f32 = 5.0;

/// How far the sound may be from the picture within a file, in seconds heard,
/// before it moves. It covers the jitter of the reports.
const PICTURE_TOLERANCE_SECONDS: f64 = 0.05;

/// Crossfade, in seconds, when the sound moves to where the picture is.
const JUMP_FADE_SECONDS: f32 = 0.005;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields, validate = media_audio_validate_params -> ModuleParamErrors)]
struct MediaAudioParams {
    #[input("the media files whose audio tracks play, one after another")]
    files: Vec<Wav>,
    #[input("playback rate: 1 normal speed, 2 double, 0 silent", range = (0.0, 16.0))]
    #[serde(default = "default_speed")]
    #[deserr(default = default_speed())]
    speed: f64,
    #[input("where each file starts, in seconds", range = (0.0, ..))]
    #[serde(default)]
    #[deserr(default)]
    loop_start: f64,
    #[input("where each file ends, in seconds; the end of the file when unset")]
    #[serde(default)]
    #[deserr(default)]
    loop_end: Option<f64>,
    #[input("whether the sound follows reports of where the picture is")]
    #[serde(default)]
    #[deserr(default)]
    follows_picture: bool,
    #[input("the place in files of the file the picture shows")]
    #[serde(default)]
    #[deserr(default)]
    picture_file: usize,
    #[input("where the picture is in that file, in seconds", range = (0.0, ..))]
    #[serde(default)]
    #[deserr(default)]
    picture_seconds: f64,
    #[input("the number of the picture's report; each new number is acted on once")]
    #[serde(default)]
    #[deserr(default)]
    picture_report: f64,
}

fn media_audio_validate_params(
    params: MediaAudioParams,
    _location: deserr::ValuePointerRef,
) -> Result<MediaAudioParams, ModuleParamErrors> {
    let mut errors = ModuleParamErrors::default();
    if params.files.is_empty() {
        errors.add(
            "files".to_string(),
            "files must name at least one file".to_string(),
        );
    }
    if !params.speed.is_finite() || !(0.0..=MAX_SPEED).contains(&params.speed) {
        errors.add(
            "speed".to_string(),
            format!("speed must be between 0 and {MAX_SPEED}"),
        );
    }
    if !params.loop_start.is_finite() || params.loop_start < 0.0 {
        errors.add(
            "loopStart".to_string(),
            "loopStart must be 0 or more seconds".to_string(),
        );
    }
    if let Some(end) = params.loop_end
        && (!end.is_finite() || end <= params.loop_start)
    {
        errors.add(
            "loopEnd".to_string(),
            "loopEnd must be later than loopStart".to_string(),
        );
    }
    if !params.picture_seconds.is_finite() || params.picture_seconds < 0.0 {
        errors.add(
            "pictureSeconds".to_string(),
            "pictureSeconds must be 0 or more seconds".to_string(),
        );
    }
    if errors.is_empty() {
        Ok(params)
    } else {
        Err(errors)
    }
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct MediaAudioOutputs {
    #[output("output", "the media files' audio, stereo when one has a two-channel track", type = cv, default)]
    sample: PolyOutput,
}

/// The part of one file that plays, in frames of its audio track.
#[derive(Clone, Copy, Default)]
struct Window {
    lo: f64,
    /// `hi <= lo` means there is nothing to play.
    hi: f64,
    /// Fade length at each end.
    fade: f64,
    /// Track frames per engine sample at normal speed.
    rate_ratio: f64,
}

impl Window {
    fn is_empty(&self) -> bool {
        self.hi <= self.lo
    }

    fn gain(&self, position: f64) -> f32 {
        if self.fade > 0.0 {
            ((position - self.lo).min(self.hi - position) / self.fade).clamp(0.0, 1.0) as f32
        } else {
            1.0
        }
    }
}

#[derive(Default)]
struct MediaAudioState {
    /// Which file plays.
    index: usize,
    /// Playback position in frames of that file's audio track.
    position: f64,
    /// Whether `position` has been placed at the start. Carried across patch
    /// updates so playback continues where it was.
    started: bool,
    /// Hash of the paths of the files `index` counts in.
    list: u64,
    /// Engine sample rate, captured in init.
    sample_rate: f32,
    /// The window of the file that plays. The track's rate only resolves after
    /// connect(), so on_patch_update sets this.
    window: Window,
    /// The last report of the picture acted on; 0 before the first.
    report: f64,
    /// Engine samples since that report, or since the list started over.
    since_report: u32,
    /// Whether a report has placed the sound since the list started over.
    placed: bool,
    /// What the sound left when it moved to the picture, fading out.
    leaving: Option<Leaving>,
}

/// A place in a file that playback has left.
#[derive(Clone, Copy)]
struct Leaving {
    index: usize,
    position: f64,
    window: Window,
    /// Falls from 1 to 0.
    level: f32,
}

const MEDIA_AUDIO_DOCS: ModuleDocs = ModuleDocs {
    summary: "Looping media audio tracks",
    description: "Loops the audio tracks of media files, one after another, at a fixed speed. \
                  Reach it through the `.audio` of `$v.video` or `$v.videoPlaylist` rather \
                  than creating one directly.",
    categories: &[ReferenceCategory::Sampler],
    sections: &[],
    examples: &[],
};

#[module(name = "_mediaAudio", stereo = derived, docs = MEDIA_AUDIO_DOCS, lanes_derive = media_audio_derive_lane_count, args(files), has_init, patch_update)]
pub struct MediaAudio {
    params: MediaAudioParams,
    outputs: MediaAudioOutputs,
    state: MediaAudioState,
}

/// The channel of a file with `file_channels` that output `output` plays, in a
/// module with `sides` outputs per lane. A two-channel file is one stereo lane,
/// and any other file's channels are mono lanes, heard on both sides.
fn source_channel(file_channels: usize, output: usize, sides: usize) -> usize {
    if file_channels == 2 {
        output
    } else {
        output / sides
    }
}

impl MediaAudioParams {
    /// The window of file `index`; empty until its audio is connected.
    fn window(&self, index: usize, engine_rate: f64) -> Window {
        let Some(wav) = self.files.get(index) else {
            return Window::default();
        };
        let wav_rate = wav.sample_rate() as f64;
        let frames = wav.frame_count();
        if wav_rate <= 0.0 || engine_rate <= 0.0 || frames == 0 {
            return Window::default();
        }
        let last = (frames - 1) as f64;
        Window {
            lo: (self.loop_start * wav_rate).min(last),
            hi: self.loop_end.map_or(last, |end| (end * wav_rate).min(last)),
            fade: EDGE_FADE_SECONDS * wav_rate,
            rate_ratio: wav_rate / engine_rate,
        }
    }

    fn list_hash(&self) -> u64 {
        let mut hasher = DefaultHasher::new();
        for wav in &self.files {
            wav.path().hash(&mut hasher);
        }
        hasher.finish()
    }
}

impl MediaAudio {
    fn init(&mut self, sample_rate: f32) {
        self.state.sample_rate = sample_rate;
    }

    /// Moves on to the next file with something to play, which is the same one
    /// when no other has, carrying over how far playback ran past the end.
    fn next_file(&mut self) {
        let count = self.params.files.len();
        let state = &mut self.state;
        let old = state.window;
        for step in 1..=count {
            let index = (state.index + step) % count;
            let window = self.params.window(index, state.sample_rate as f64);
            if window.is_empty() {
                continue;
            }
            let past = if old.rate_ratio > 0.0 {
                (state.position - old.hi).max(0.0) * window.rate_ratio / old.rate_ratio
            } else {
                0.0
            };
            state.index = index;
            state.window = window;
            state.position = window.lo + past % (window.hi - window.lo);
            return;
        }
    }

    /// Whether the sound keeps to the picture: reports of it are arriving, or
    /// the first is still awaited.
    fn is_following(&self) -> bool {
        let timeout = if self.state.placed {
            PICTURE_TIMEOUT_SECONDS
        } else {
            FIRST_PICTURE_TIMEOUT_SECONDS
        };
        self.params.follows_picture
            && (self.state.since_report as f32) < timeout * self.state.sample_rate
    }

    /// Acts on the picture's newest report: moves to its file and position,
    /// unless the sound is there already.
    fn follow_picture(&mut self) {
        let index = self.params.picture_file;
        let state = &mut self.state;
        if !self.params.follows_picture
            || self.params.picture_report == state.report
            || index >= self.params.files.len()
        {
            return;
        }
        state.report = self.params.picture_report;
        state.since_report = 0;
        let window = self.params.window(index, state.sample_rate as f64);
        if window.is_empty() {
            return;
        }
        let file_rate = window.rate_ratio * state.sample_rate as f64;
        let position = window.lo + self.params.picture_seconds * file_rate;
        let tolerance = PICTURE_TOLERANCE_SECONDS * file_rate * self.params.speed;
        let is_there = index == state.index && (position - state.position).abs() <= tolerance;
        if state.placed && is_there {
            return;
        }
        // Before its first placing the sound is silent, unless it plays by itself.
        let was_heard = state.placed || state.position > state.window.lo;
        state.leaving = Some(Leaving {
            index: state.index,
            position: state.position,
            window: state.window,
            level: if was_heard { 1.0 } else { 0.0 },
        });
        state.placed = true;
        state.index = index;
        state.window = window;
        state.position = position;
    }

    fn update(&mut self, _sample_rate: f32) {
        let lanes = self.lane_count();
        let sides = self.channels();
        let follows = self.is_following();
        self.state.since_report = self.state.since_report.saturating_add(1);
        let awaits_picture = follows && !self.state.placed;
        if self.state.window.is_empty() || self.params.speed == 0.0 || awaits_picture {
            for lane in 0..lanes {
                self.outputs.sample.set(lane, 0.0);
            }
            return;
        }

        // A sound that follows holds, silent, at the end of a file until the
        // picture moves on.
        if self.state.position >= self.state.window.hi && !follows {
            self.next_file();
        }
        let state = &mut self.state;
        state.position = state.position.max(state.window.lo);

        let position = state.position;
        let gain = state.window.gain(position);
        let wav = &self.params.files[state.index];
        let play = |wav: &Wav, position: f64, lane: usize| {
            let samples = wav.channel(source_channel(wav.channel_count(), lane, sides));
            // A wav's samples are -1 to 1; the engine's audio is -5 to 5V.
            hermite_clamped(samples, position) * 5.0
        };
        if let Some(leaving) = &mut state.leaving {
            let old = &self.params.files[leaving.index];
            let old_gain = leaving.window.gain(leaving.position) * leaving.level;
            let new_gain = gain * (1.0 - leaving.level);
            for lane in 0..lanes {
                let sample = play(wav, position, lane) * new_gain
                    + play(old, leaving.position, lane) * old_gain;
                self.outputs.sample.set(lane, sample);
            }
            leaving.position += self.params.speed * leaving.window.rate_ratio;
            leaving.level -= 1.0 / (JUMP_FADE_SECONDS * state.sample_rate);
            if leaving.level <= 0.0 {
                state.leaving = None;
            }
        } else {
            for lane in 0..lanes {
                self.outputs
                    .sample
                    .set(lane, play(wav, position, lane) * gain);
            }
        }

        if position < state.window.hi {
            state.position += self.params.speed * state.window.rate_ratio;
        }
    }
}

impl modular_runtime::types::PatchUpdateHandler for MediaAudio {
    fn on_patch_update(&mut self) {
        let list = self.params.list_hash();
        let count = self.params.files.len();
        let restarts = count > 1 || self.params.follows_picture;
        let state = &mut self.state;
        // A playlist whose files change starts over, as its picture does.
        if state.index >= count || (restarts && state.list != list) {
            state.index = 0;
            state.started = false;
            state.placed = false;
            state.since_report = 0;
            state.leaving = None;
        }
        state.list = list;
        state.window = self.params.window(state.index, state.sample_rate as f64);
        if state.window.is_empty() {
            self.next_file();
        } else if !state.started {
            state.position = state.window.lo;
        }
        self.state.started |= !self.state.window.is_empty();
        self.follow_picture();
    }
}

message_handlers!(impl MediaAudio {});

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::json;

    use crate::get_constructors;
    use crate::get_params_deserializers;
    use modular_runtime::params::DeserializedParams;
    use modular_runtime::patch::Patch;
    use modular_runtime::types::{SameIds, SampleBuffer, Sampleable, WavData};

    use super::source_channel;

    const SAMPLE_RATE: f32 = 48000.0;

    fn module_with(params: serde_json::Value) -> Box<dyn Sampleable> {
        let deserializers = get_params_deserializers();
        let cached = deserializers["_mediaAudio"](params)
            .unwrap_or_else(|e| panic!("params deserialization failed: {e}"));
        get_constructors()["_mediaAudio"](
            "m",
            SAMPLE_RATE,
            DeserializedParams {
                params: cached.params,
                lane_count: cached.lane_count,
                f64_inputs: false,
                channels: 1,
            },
            1,
            modular_runtime::types::ProcessingMode::Block,
        )
        .unwrap_or_else(|e| panic!("constructor failed: {e}"))
    }

    fn params(extra: serde_json::Value) -> serde_json::Value {
        let mut v = json!({ "files": [{ "type": "wav_ref", "path": "t", "channels": 1 }] });
        v.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        v
    }

    /// A mono track whose sample `i` is `i / 10000`, so the output names the frame.
    fn ramp_wav(frames: usize) -> Arc<WavData> {
        let samples = (0..frames).map(|i| i as f32 / 10_000.0).collect();
        Arc::new(WavData::new(
            SampleBuffer::from_samples(vec![samples], SAMPLE_RATE),
            None,
        ))
    }

    fn connected(extra: serde_json::Value, frames: usize) -> Box<dyn Sampleable> {
        let module = module_with(params(extra));
        let mut patch = Patch::new();
        patch.wav_data.insert("t".to_string(), ramp_wav(frames));
        module.connect(&patch);
        module.on_patch_update();
        module
    }

    fn tick(module: &dyn Sampleable) -> f32 {
        module.start_block();
        module.ensure_processed();
        module.get_value_at("output", 0, 0)
    }

    /// The frame a ramp-track output names: the output is `frame / 10000 * 5`.
    fn frame_of(output: f32) -> f32 {
        output / 5.0 * 10_000.0
    }

    #[test]
    fn plays_from_the_loop_start() {
        let module = connected(json!({ "loopStart": 0.01 }), 4800);
        let outputs: Vec<f32> = (0..200).map(|_| tick(module.as_ref())).collect();
        // Past the fade at the loop start, sample n is frame 480 + n.
        assert!((frame_of(outputs[100]) - 580.0).abs() < 0.01);
        assert!((frame_of(outputs[199]) - 679.0).abs() < 0.01);
    }

    #[test]
    fn fades_in_from_silence_at_the_loop_start() {
        let module = connected(json!({ "loopStart": 0.01 }), 4800);
        assert_eq!(tick(module.as_ref()), 0.0);
        // Ten frames into a 48-frame fade the gain is about a fifth.
        let early = (0..10).map(|_| tick(module.as_ref())).next_back().unwrap();
        let full = 490.0 / 10_000.0 * 5.0;
        assert!(early > 0.0 && early < full * 0.5, "early = {early}");
    }

    #[test]
    fn loops_back_to_the_start_at_the_loop_end() {
        let module = connected(json!({ "loopEnd": 0.01 }), 4800);
        // The loop is 480 frames long; after one pass the frames repeat.
        let first: Vec<f32> = (0..480).map(|_| tick(module.as_ref())).collect();
        let second: Vec<f32> = (0..480).map(|_| tick(module.as_ref())).collect();
        assert!((first[100] - second[100]).abs() < 1e-4);
        assert!((first[300] - second[300]).abs() < 1e-4);
    }

    #[test]
    fn speed_scales_how_far_each_sample_advances() {
        let module = connected(json!({ "speed": 2.0 }), 4800);
        let outputs: Vec<f32> = (0..200).map(|_| tick(module.as_ref())).collect();
        assert!((frame_of(outputs[150]) - 300.0).abs() < 0.01);
    }

    #[test]
    fn speed_zero_is_silent() {
        let module = connected(json!({ "speed": 0.0 }), 4800);
        for _ in 0..100 {
            assert_eq!(tick(module.as_ref()), 0.0);
        }
    }

    #[test]
    fn a_patch_update_keeps_playing_from_where_it_was() {
        let module = connected(json!({}), 48_000);
        for _ in 0..1000 {
            tick(module.as_ref());
        }
        module.on_patch_update();
        let next = tick(module.as_ref());
        assert!((frame_of(next) - 1000.0).abs() < 0.01);
    }

    /// Files `a`, `b`, … each `frames` long, holding at 0.1, 0.2, … so that the
    /// output names the file, and `list` of them played by one module.
    fn playlist(list: &[&str], frames: usize) -> (Box<dyn Sampleable>, Patch) {
        let files: Vec<_> = list
            .iter()
            .map(|path| json!({ "type": "wav_ref", "path": path, "channels": 1 }))
            .collect();
        let module = module_with(json!({ "files": files }));
        let mut patch = Patch::new();
        for (i, path) in ["a", "b", "c"].iter().enumerate() {
            let samples = vec![vec![(i + 1) as f32 / 10.0; frames]];
            patch.wav_data.insert(
                path.to_string(),
                Arc::new(WavData::new(
                    SampleBuffer::from_samples(samples, SAMPLE_RATE),
                    None,
                )),
            );
        }
        module.connect(&patch);
        module.on_patch_update();
        (module, patch)
    }

    /// The level heard halfway through each of the next `count` files.
    fn heard(module: &dyn Sampleable, frames: usize, count: usize) -> Vec<f32> {
        (0..count)
            .map(|_| {
                let outputs: Vec<f32> = (0..frames - 1).map(|_| tick(module)).collect();
                (outputs[frames / 2] * 10.0 / 5.0).round() / 10.0
            })
            .collect()
    }

    #[test]
    fn plays_files_one_after_another_and_starts_over() {
        let (module, _patch) = playlist(&["a", "b", "c"], 480);
        assert_eq!(heard(module.as_ref(), 480, 5), [0.1, 0.2, 0.3, 0.1, 0.2]);
    }

    #[test]
    fn skips_a_file_that_is_not_loaded() {
        let (module, _patch) = playlist(&["missing", "b", "missing", "c"], 480);
        assert_eq!(heard(module.as_ref(), 480, 3), [0.2, 0.3, 0.2]);
    }

    #[test]
    fn a_patch_update_keeps_a_playlist_on_its_file_until_the_list_changes() {
        let (old, _) = playlist(&["a", "b", "c"], 480);
        heard(old.as_ref(), 480, 1);
        let (same, _patch) = playlist(&["a", "b", "c"], 480);
        same.transfer_state_from(old.as_ref(), &SameIds);
        same.on_patch_update();
        assert_eq!(heard(same.as_ref(), 480, 1), [0.2]);

        let (changed, _patch) = playlist(&["c", "b", "a"], 480);
        changed.transfer_state_from(same.as_ref(), &SameIds);
        changed.on_patch_update();
        assert_eq!(heard(changed.as_ref(), 480, 1), [0.3]);
    }

    /// A playlist of 1 s files that follows the picture, after it reports
    /// `report`: its number, the file and the seconds.
    fn following(report: Option<(f64, usize, f64)>) -> (Box<dyn Sampleable>, Patch) {
        let files: Vec<_> = ["a", "b", "c"]
            .iter()
            .map(|path| json!({ "type": "wav_ref", "path": path, "channels": 1 }))
            .collect();
        let mut params = json!({ "files": files, "followsPicture": true });
        if let Some((number, file, seconds)) = report {
            params["pictureReport"] = json!(number);
            params["pictureFile"] = json!(file);
            params["pictureSeconds"] = json!(seconds);
        }
        let module = module_with(params);
        let mut patch = Patch::new();
        for (i, path) in ["a", "b", "c"].iter().enumerate() {
            // File `i` rises from `i` to `i + 1`, so a sample names its place.
            let samples = (0..48_000)
                .map(|n| i as f32 + n as f32 / 48_000.0)
                .collect();
            patch.wav_data.insert(
                path.to_string(),
                Arc::new(WavData::new(
                    SampleBuffer::from_samples(vec![samples], SAMPLE_RATE),
                    None,
                )),
            );
        }
        module.connect(&patch);
        module.on_patch_update();
        (module, patch)
    }

    /// The module `old` becomes when the picture reports, as an edit rebuilds it.
    fn reported(old: &dyn Sampleable, report: (f64, usize, f64)) -> (Box<dyn Sampleable>, Patch) {
        let (new, patch) = following(Some(report));
        new.transfer_state_from(old, &SameIds);
        new.on_patch_update();
        (new, patch)
    }

    /// The place heard after `seconds`: 1.25 is a quarter into the second file.
    fn place_after(module: &dyn Sampleable, seconds: f32) -> f32 {
        let count = (seconds * SAMPLE_RATE) as usize;
        (0..count).map(|_| tick(module)).last().unwrap() / 5.0
    }

    #[test]
    fn waits_for_the_picture_then_joins_it() {
        let (module, _patch) = following(None);
        assert_eq!(place_after(module.as_ref(), 0.5), 0.0);
        let (module, _patch) = reported(module.as_ref(), (1.0, 1, 0.25));
        assert!((place_after(module.as_ref(), 0.1) - 1.35).abs() < 0.001);
    }

    #[test]
    fn holds_at_the_end_of_a_file_until_the_picture_moves_on() {
        let (module, _patch) = following(Some((1.0, 0, 0.9)));
        assert_eq!(place_after(module.as_ref(), 0.2), 0.0);
        let (module, _patch) = reported(module.as_ref(), (2.0, 1, 0.0));
        assert!((place_after(module.as_ref(), 0.1) - 1.1).abs() < 0.001);
    }

    #[test]
    fn stays_put_when_a_report_is_close_and_moves_when_it_is_not() {
        let (module, _patch) = following(Some((1.0, 0, 0.0)));
        place_after(module.as_ref(), 0.2);
        let (module, _patch) = reported(module.as_ref(), (2.0, 0, 0.17));
        assert!((place_after(module.as_ref(), 0.1) - 0.3).abs() < 0.001);
        let (module, _patch) = reported(module.as_ref(), (3.0, 0, 0.6));
        assert!((place_after(module.as_ref(), 0.1) - 0.7).abs() < 0.001);
    }

    #[test]
    fn moves_to_the_picture_without_a_click() {
        let (module, _patch) = following(Some((1.0, 2, 0.5)));
        let before = place_after(module.as_ref(), 0.1);
        let (module, _patch) = reported(module.as_ref(), (2.0, 0, 0.5));
        let mut last = before;
        for _ in 0..480 {
            let next = tick(module.as_ref()) / 5.0;
            assert!((next - last).abs() < 0.02, "{last} to {next}");
            last = next;
        }
    }

    #[test]
    fn acts_on_a_report_once() {
        let (module, _patch) = following(Some((1.0, 0, 0.1)));
        place_after(module.as_ref(), 0.4);
        module.on_patch_update();
        assert!((place_after(module.as_ref(), 0.1) - 0.6).abs() < 0.001);
    }

    #[test]
    fn plays_on_by_itself_when_reports_stop() {
        let (module, _patch) = following(Some((1.0, 0, 0.5)));
        // It holds from the end of the file until a second without a report.
        assert_eq!(place_after(module.as_ref(), 0.9), 0.0);
        assert!((place_after(module.as_ref(), 0.4) - 1.3).abs() < 0.001);

        let (silent, _patch) = following(None);
        assert!((place_after(silent.as_ref(), 5.2) - 0.2).abs() < 0.001);
    }

    #[test]
    fn a_mono_file_beside_a_stereo_one_plays_on_both_sides() {
        let sides = |file_channels| [0, 1].map(|output| source_channel(file_channels, output, 2));
        assert_eq!(sides(2), [0, 1]);
        assert_eq!(sides(1), [0, 0]);
        // Mono lanes stay one channel each.
        assert_eq!(
            [0, 1, 2].map(|output| source_channel(3, output, 1)),
            [0, 1, 2]
        );
    }

    #[test]
    fn is_silent_until_the_audio_is_connected() {
        let module = module_with(params(json!({})));
        module.on_patch_update();
        assert_eq!(tick(module.as_ref()), 0.0);
    }

    #[test]
    fn rejects_unplayable_settings() {
        let deserializers = get_params_deserializers();
        let try_params = |extra: serde_json::Value| deserializers["_mediaAudio"](params(extra));
        assert!(try_params(json!({})).is_ok());
        assert!(try_params(json!({ "files": [] })).is_err());
        assert!(try_params(json!({ "speed": 16.0 })).is_ok());
        assert!(try_params(json!({ "speed": 17.0 })).is_err());
        assert!(try_params(json!({ "speed": -1.0 })).is_err());
        assert!(try_params(json!({ "loopStart": -1.0 })).is_err());
        assert!(try_params(json!({ "loopStart": 1.0, "loopEnd": 1.0 })).is_err());
        assert!(try_params(json!({ "loopStart": 1.0, "loopEnd": 2.0 })).is_ok());
    }
}
