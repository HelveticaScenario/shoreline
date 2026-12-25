//! Asset loads run on a background worker thread, so a large file never
//! blocks the Electron main process event loop.

use std::sync::Arc;

use napi::Result;
use napi::bindgen_prelude::{AsyncTask, Task};
use napi_derive::napi;
use parking_lot::Mutex;

use crate::asset_decode::{load_drawing_into, load_media_audio_into, load_wav_into};
use crate::{Synthesizer, WavCache, WavLoadInfo, drawing_cache};

pub struct PreloadWavTask {
    wav_cache: Arc<Mutex<WavCache>>,
    path: String,
}

impl Task for PreloadWavTask {
    type Output = WavLoadInfo;
    type JsValue = WavLoadInfo;

    fn compute(&mut self) -> Result<Self::Output> {
        load_wav_into(&self.wav_cache, &self.path)
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct PreloadMediaAudioTask {
    wav_cache: Arc<Mutex<WavCache>>,
    path: String,
}

impl Task for PreloadMediaAudioTask {
    type Output = Option<WavLoadInfo>;
    type JsValue = Option<WavLoadInfo>;

    fn compute(&mut self) -> Result<Self::Output> {
        load_media_audio_into(&self.wav_cache, &self.path)
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct PreloadDrawingTask {
    wav_cache: Arc<Mutex<WavCache>>,
    drawing_cache: Arc<Mutex<drawing_cache::DrawingCache>>,
    path: String,
    need_morphs: bool,
}

impl Task for PreloadDrawingTask {
    type Output = drawing_cache::DrawingLoadInfo;
    type JsValue = drawing_cache::DrawingLoadInfo;

    fn compute(&mut self) -> Result<Self::Output> {
        load_drawing_into(
            &self.wav_cache,
            &self.drawing_cache,
            &self.path,
            self.need_morphs,
        )
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
impl Synthesizer {
    /// Decode a WAV file into the cache on a background worker thread so large
    /// files never block the Electron main process event loop or VM timeout.
    #[napi(ts_return_type = "Promise<WavLoadInfo>")]
    pub fn preload_wav(&self, path: String) -> AsyncTask<PreloadWavTask> {
        AsyncTask::new(PreloadWavTask {
            wav_cache: Arc::clone(&self.wav_cache),
            path,
        })
    }

    /// Decode a workspace media file's audio track into the cache on a
    /// background worker thread.
    #[napi(ts_return_type = "Promise<WavLoadInfo | null>")]
    pub fn preload_media_audio(&self, path: String) -> AsyncTask<PreloadMediaAudioTask> {
        AsyncTask::new(PreloadMediaAudioTask {
            wav_cache: Arc::clone(&self.wav_cache),
            path,
        })
    }

    /// Trace an SVG drawing into the cache on a background worker thread, with
    /// the pairwise morph tables between its frames when `blend` is set.
    #[napi(ts_return_type = "Promise<DrawingLoadInfo>")]
    pub fn preload_drawing(&self, path: String, blend: bool) -> AsyncTask<PreloadDrawingTask> {
        AsyncTask::new(PreloadDrawingTask {
            wav_cache: Arc::clone(&self.wav_cache),
            drawing_cache: Arc::clone(&self.drawing_cache),
            path,
            need_morphs: blend,
        })
    }
}
