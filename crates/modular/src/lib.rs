#[cfg(feature = "alloc-detector")]
mod alloc_detector;

mod audio;
mod commands;
#[cfg(target_os = "macos")]
mod coreaudio_devices;
mod denormals;
#[cfg(all(test, target_os = "macos"))]
mod device_loss_tests;
mod device_poll;
mod drawing_cache;
#[cfg(all(test, target_os = "macos"))]
mod pinned_output_tests;
use device_poll::DeviceReport;
mod graph_analysis;
mod link;
#[cfg(all(test, target_os = "linux"))]
mod linux_hosts_tests;
mod media_audio;
mod midi;
mod output_choice;
mod panic_log;
mod param_edits;
mod params_cache;
mod patch_edits;
mod patch_mixer;
mod patch_slots;
mod recording;
mod scope_buffer;
mod scope_swap;
mod session_clock;
mod stream_health;
mod stream_resolve;
mod streams;
mod tap;
mod trace;
mod track_gates;
mod validation;
#[cfg(target_os = "windows")]
mod wasapi_devices;
mod wav_bpm;
mod wav_metadata;

/// Dev-only: route every native-addon allocation through the audio-thread
/// allocation detector (see [`alloc_detector`]). Compiled only with
/// `--features=alloc-detector` (`pnpm build-native-alloc` or `pnpm start:alloc`); the default build installs no
/// global allocator.
#[cfg(feature = "alloc-detector")]
#[global_allocator]
static GLOBAL_ALLOC: alloc_detector::AudioAllocDetector = alloc_detector::AudioAllocDetector;

use napi::bindgen_prelude::{AsyncTask, Buffer, Float32Array, Task};
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use modular_core::{
    PatchGraph,
    dsp::schema,
    types::{ROOT_CLOCK_ID, ScopeAutoScaleResult, ScopeBufferKey, ScopeStats},
};
use napi::Result;
use napi_derive::napi;

use crate::audio::{
    ApplyPatchError, AudioBudgetSnapshot, AudioDeviceCache, AudioState, CurrentAudioState,
    DeviceCacheSnapshot, HostDeviceInfo, PatchSubmission, ScopeControlUpdate, TransportSnapshot,
};
use crate::commands::{GraphCommand, QueuedTrigger, TransportMeta};
use crate::midi::MidiInputManager;
use crate::output_choice::OutputChoice;
use crate::stream_resolve::{
    Fit, OpenRequest, OutputTarget, append_warning, chosen_input, host_for_id,
    missing_output_warning, system_default_output_id,
};
use crate::streams::{Streams, StreamsChange};

use modular_core::dsp::utilities::video_tap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

include!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../reserved_member_names.rs"
));

/// The member names of collections and patterns, which the first segment of a
/// module's name cannot take.
#[napi]
pub fn get_reserved_member_names() -> Vec<String> {
    RESERVED_MEMBER_NAMES
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// Every module's schema as pretty JSON. The native build writes it to
/// `schemas.json`, which the renderer and the DSL types import.
#[napi]
pub fn schemas_json() -> String {
    serde_json::to_string_pretty(&schema()).expect("module schemas serialize")
}

/// The Docs panel's reference categories as pretty JSON. The native build
/// writes it to `referenceCategories.json`.
#[napi]
pub fn reference_categories_json() -> String {
    serde_json::to_string_pretty(&modular_core::reference_category::reference_categories())
        .expect("reference categories serialize")
}

/// The V/Oct voltage of each note of a chord or scale signal literal like
/// `c3:M7` or `d(dorian)`, lowest first.
#[napi]
pub fn note_voltages(literal: String) -> Result<Vec<f64>> {
    modular_core::dsp::utilities::ScaleSpec::parse(&literal)
        .map(|spec| spec.note_voltages().collect())
        .map_err(|e| napi::Error::from_reason(format!("\"{literal}\": {e}")))
}

/// Whether this CPU has every x86 extension the addon was compiled to assume
/// (`target-cpu` in `.cargo/config.toml`). Compiled code may use those
/// instructions anywhere, so the app calls this only from a probe child
/// process (`src/main/cpuGate.ts`) where an illegal instruction cannot take
/// down the app. Reads CPUID at runtime, since compile-time feature detection
/// reports every compiled-in feature as present.
#[napi]
pub fn cpu_supports_build() -> bool {
    #[cfg(target_arch = "x86_64")]
    {
        use std::arch::x86_64::__cpuid;
        // (compiled to assume it, CPUID leaf 1 ECX bit)
        let required = [
            (cfg!(target_feature = "sse3"), 0),
            (cfg!(target_feature = "ssse3"), 9),
            (cfg!(target_feature = "cmpxchg16b"), 13),
            (cfg!(target_feature = "sse4.1"), 19),
            (cfg!(target_feature = "sse4.2"), 20),
            (cfg!(target_feature = "popcnt"), 23),
        ];
        let ecx = __cpuid(1).ecx;
        // x86-64-v2 also assumes LAHF/SAHF in 64-bit mode, which has no stable
        // `target_feature` cfg; SSE4.2 marks a v2 build.
        let lahf_sahf = !cfg!(target_feature = "sse4.2") || __cpuid(0x8000_0001).ecx & 1 != 0;
        lahf_sahf
            && required
                .iter()
                .all(|&(compiled, bit)| !compiled || ecx & (1 << bit) != 0)
    }
    #[cfg(not(target_arch = "x86_64"))]
    {
        true
    }
}

/// The MIDI device name notes played on the computer keyboard arrive from.
#[napi]
pub const KEYBOARD_MIDI_DEVICE: &str = midi::KEYBOARD_DEVICE;

/// Number of video tap slots the engine publishes.
#[napi]
pub const MAX_VIDEO_TAPS: u32 = video_tap::MAX_VIDEO_TAPS as u32;

/// Samples of history each video tap keeps.
#[napi]
pub const VIDEO_HISTORY_LEN: u32 = video_tap::VIDEO_HISTORY_LEN as u32;

// ============================================================================
// WAV Cache
// ============================================================================

/// Parse raw RIFF chunks to detect wavetable frame boundaries before the audio is
/// decoded. Looks for vendor-specific chunks:
/// - `clm ` (Serum): ASCII payload starting with `<!>` then frame-size digits.
/// - `uhWT` (u-he Hive): presence implies frame size of 2048 (format undocumented).
/// - `srge` (Surge): `[i32 version][i32 frame_size]`, version must be 1.
///
/// Returns `None` for non-WAV files, missing/unknown metadata, or any I/O errors.
/// Never panics. Runs on the main thread.
fn detect_wavetable_frame_size(file_path: &Path) -> Option<usize> {
    use std::io::{Read, Seek, SeekFrom};

    let mut file = std::fs::File::open(file_path).ok()?;

    // RIFF header: "RIFF" <u32 size> "WAVE"
    let mut header = [0u8; 12];
    file.read_exact(&mut header).ok()?;
    if &header[0..4] != b"RIFF" || &header[8..12] != b"WAVE" {
        return None;
    }

    // Walk chunks: 4-byte id + 4-byte LE size + payload (padded to even length).
    loop {
        let mut chunk_header = [0u8; 8];
        match file.read_exact(&mut chunk_header) {
            Ok(()) => {}
            Err(_) => return None, // EOF or truncated — no metadata found
        }

        let id = [
            chunk_header[0],
            chunk_header[1],
            chunk_header[2],
            chunk_header[3],
        ];
        let size = u32::from_le_bytes([
            chunk_header[4],
            chunk_header[5],
            chunk_header[6],
            chunk_header[7],
        ]) as u64;

        match &id {
            b"clm " => {
                // Serum: ASCII like "<!>2048 10000000 wavetable Foo"
                let read_len = size.min(256) as usize;
                let mut buf = vec![0u8; read_len];
                if file.read_exact(&mut buf).is_err() {
                    return None;
                }
                // Skip remaining payload + padding to stay aligned in case we continue
                let remaining = size - read_len as u64;
                let padding = if size % 2 == 1 { 1 } else { 0 };
                if remaining + padding > 0
                    && file
                        .seek(SeekFrom::Current((remaining + padding) as i64))
                        .is_err()
                {
                    // best-effort: return what we found below
                }
                if let Some(stripped) = buf.strip_prefix(b"<!>") {
                    let digits: Vec<u8> = stripped
                        .iter()
                        .copied()
                        .take_while(|b| b.is_ascii_digit())
                        .collect();
                    // Only parse if we saw a non-digit terminator within the buffer;
                    // otherwise the number may have been truncated by the 256-byte read cap.
                    if !digits.is_empty()
                        && digits.len() < stripped.len()
                        && let Ok(s) = std::str::from_utf8(&digits)
                        && let Ok(n) = s.parse::<usize>()
                        && n > 0
                    {
                        return Some(n);
                    }
                }
                // No parseable frame size — keep scanning
            }
            b"uhWT" => {
                // u-he Hive: format undocumented; presence implies 2048.
                return Some(2048);
            }
            b"srge" => {
                // Surge: [i32 version][i32 frame_size], version must be 1.
                if size >= 8 {
                    let mut payload = [0u8; 8];
                    if file.read_exact(&mut payload).is_err() {
                        return None;
                    }
                    let version =
                        i32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
                    let frame_size =
                        i32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
                    // Skip rest of payload + padding
                    let remaining = size - 8;
                    let padding = if size % 2 == 1 { 1 } else { 0 };
                    if remaining + padding > 0
                        && file
                            .seek(SeekFrom::Current((remaining + padding) as i64))
                            .is_err()
                    {
                        return None;
                    }
                    if version == 1 && frame_size > 0 {
                        return Some(frame_size as usize);
                    }
                    // Version mismatch — keep scanning (another chunk might match)
                } else {
                    // Malformed srge — skip it
                    let padding = if size % 2 == 1 { 1 } else { 0 };
                    if file
                        .seek(SeekFrom::Current((size + padding) as i64))
                        .is_err()
                    {
                        return None;
                    }
                }
            }
            _ => {
                // Skip unknown chunk payload + padding byte if size is odd.
                let padding = if size % 2 == 1 { 1 } else { 0 };
                if file
                    .seek(SeekFrom::Current((size + padding) as i64))
                    .is_err()
                {
                    return None;
                }
            }
        }
    }
}

struct WavCacheEntry {
    data: Arc<modular_core::types::WavData>,
    mtime: SystemTime,
    metadata: wav_metadata::WavMetadata,
}

struct WavCache {
    entries: HashMap<String, WavCacheEntry>,
    workspace_path: PathBuf,
    /// The folder `builtin/...` paths name: the assets bundled with the app.
    builtin_path: PathBuf,
}

/// The prefix of a path naming an asset bundled with the app. A workspace path
/// starts with `/`, so the two never collide.
const BUILTIN_PREFIX: &str = "builtin/";

/// Why `file_inside` found no file.
enum FileInsideError {
    /// The path is not plain names, or it leads out of the folder.
    Outside,
    /// The file or the folder cannot be read.
    Unreadable(std::io::Error),
}

/// Whether links in a folder may lead out of it.
#[derive(Clone, Copy)]
enum Links {
    /// Followed wherever they point: a workspace can link in a sample library.
    Followed,
    /// Followed only to files inside the folder: the bundled assets.
    Contained,
}

/// The file `relative` names inside `root`, with links followed as `links`
/// allows.
fn file_inside(
    root: &Path,
    relative: &str,
    links: Links,
) -> std::result::Result<PathBuf, FileInsideError> {
    let relative = Path::new(relative);
    let mut components = relative.components().peekable();
    if components.peek().is_none()
        || !components.all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        return Err(FileInsideError::Outside);
    }
    let file = std::fs::canonicalize(root.join(relative)).map_err(FileInsideError::Unreadable)?;
    if let Links::Contained = links {
        let root = std::fs::canonicalize(root).map_err(FileInsideError::Unreadable)?;
        if !file.starts_with(&root) {
            return Err(FileInsideError::Outside);
        }
    }
    Ok(file)
}

fn build_wav_load_info(
    rel_path: &str,
    num_channels: u32,
    frame_count: u32,
    meta: &wav_metadata::WavMetadata,
    mtime: f64,
) -> WavLoadInfo {
    WavLoadInfo {
        channels: num_channels,
        frame_count,
        path: rel_path.to_string(),
        sample_rate: meta.sample_rate,
        duration: meta.frame_count as f64 / meta.sample_rate as f64,
        bit_depth: meta.bit_depth as u32,
        pitch: meta.pitch,
        playback: meta.playback.as_ref().map(|p| match p {
            wav_metadata::PlaybackMode::OneShot => "one-shot".to_string(),
            wav_metadata::PlaybackMode::Loop => "loop".to_string(),
        }),
        bpm: meta.bpm,
        beats: meta.beats,
        time_signature: meta.time_signature.map(|(num, den)| WavTimeSignature {
            num: num as u32,
            den: den as u32,
        }),
        bar_count: meta.bar_count,
        loops: meta
            .loops
            .iter()
            .map(|l| WavLoopInfo {
                loop_type: match l.loop_type {
                    wav_metadata::LoopType::Forward => "forward".to_string(),
                    wav_metadata::LoopType::PingPong => "pingpong".to_string(),
                    wav_metadata::LoopType::Backward => "backward".to_string(),
                },
                start: l.start_seconds,
                end: l.end_seconds,
            })
            .collect(),
        cue_points: meta
            .cue_points
            .iter()
            .map(|c| WavCuePointInfo {
                position: c.position_seconds,
                label: c.label.clone(),
            })
            .collect(),
        mtime,
    }
}

/// Convert a `SystemTime` to epoch milliseconds as f64. Returns 0.0 if the time
/// predates the UNIX epoch or the conversion fails — this is a cache-key hint,
/// not a correctness constraint.
fn mtime_to_epoch_millis(mtime: SystemTime) -> f64 {
    mtime
        .duration_since(SystemTime::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

impl WavCache {
    fn new(workspace_path: PathBuf) -> Self {
        Self {
            entries: HashMap::new(),
            workspace_path,
            builtin_path: PathBuf::new(),
        }
    }

    fn set_builtin_path(&mut self, path: PathBuf) {
        self.builtin_path = path;
    }

    fn set_workspace_path(&mut self, path: PathBuf) {
        if self.workspace_path != path {
            self.entries
                .retain(|key, _| key.starts_with(BUILTIN_PREFIX));
            self.workspace_path = path;
        }
    }

    /// Snapshot all cached WAV data as Arc clones (cheap) for PatchUpdate.
    fn snapshot(&self) -> HashMap<String, Arc<modular_core::types::WavData>> {
        self.entries
            .iter()
            .map(|(k, v)| (k.clone(), Arc::clone(&v.data)))
            .collect()
    }

    /// The file `path` names: a workspace-rooted `/...` path or a bundled
    /// `builtin/...` one. Every segment after the prefix must be a plain name.
    /// A workspace file may lie wherever its links lead; a bundled file, with
    /// links followed, must lie inside the bundled folder.
    fn asset_file(&self, path: &str) -> Result<PathBuf> {
        if let Some(relative) = path.strip_prefix(BUILTIN_PREFIX) {
            return file_inside(&self.builtin_path, relative, Links::Contained).map_err(|e| {
                napi::Error::from_reason(match e {
                    FileInsideError::Outside => {
                        format!("path must name a built-in file: {path}")
                    }
                    FileInsideError::Unreadable(e) => format!("no built-in file {path} ({e})"),
                })
            });
        }
        if self.workspace_path.as_os_str().is_empty() {
            return Err(napi::Error::from_reason(format!(
                "open a workspace folder to load {path}"
            )));
        }
        let outside = || {
            napi::Error::from_reason(format!(
                "path must name a file inside the workspace folder: {path}"
            ))
        };
        let relative = path.strip_prefix('/').ok_or_else(outside)?;
        file_inside(&self.workspace_path, relative, Links::Followed).map_err(|e| match e {
            FileInsideError::Outside => outside(),
            FileInsideError::Unreadable(e) => {
                napi::Error::from_reason(format!("no file {path} in the workspace folder ({e})"))
            }
        })
    }
}

/// Decode a media file's audio track without holding any cache lock (safe on a
/// worker thread).
fn decode_media_audio_file(
    key: &str,
    full_path: &Path,
    mtime: SystemTime,
) -> Result<Option<(WavCacheEntry, WavLoadInfo)>> {
    let Some(audio) =
        media_audio::decode_audio(full_path, Some(media_audio::MAX_MEDIA_DURATION_SECONDS))
            .map_err(napi::Error::from_reason)?
    else {
        return Ok(None);
    };
    let frame_count = audio.channels.first().map_or(0, Vec::len);
    let channel_count = audio.channels.len();
    let wav_metadata = wav_metadata::WavMetadata {
        sample_rate: audio.sample_rate,
        frame_count: frame_count as u64,
        bit_depth: 32,
        pitch: None,
        playback: None,
        bpm: None,
        beats: None,
        time_signature: None,
        bar_count: None,
        loops: Vec::new(),
        cue_points: Vec::new(),
    };
    let info = build_wav_load_info(
        key,
        channel_count as u32,
        frame_count as u32,
        &wav_metadata,
        mtime_to_epoch_millis(mtime),
    );
    let entry = WavCacheEntry {
        data: Arc::new(modular_core::types::WavData::new(
            modular_core::types::SampleBuffer::from_samples(
                audio.channels,
                audio.sample_rate as f32,
            ),
            None,
        )),
        mtime,
        metadata: wav_metadata,
    };
    Ok(Some((entry, info)))
}

/// Decode a WAV file and extract RIFF/BPM metadata without holding any cache
/// lock (safe on a worker thread).
fn decode_wav_file(
    path: &str,
    full_path: &Path,
    mtime: SystemTime,
) -> Result<(WavCacheEntry, WavLoadInfo)> {
    let decoded = media_audio::decode_audio(full_path, None)
        .map_err(|e| napi::Error::from_reason(format!("Failed to read WAV file: {e}")))?
        .ok_or_else(|| {
            napi::Error::from_reason(format!("WAV file has no audio: {}", full_path.display()))
        })?;
    let file_sample_rate = decoded.sample_rate as f32;
    let channels = decoded.channels;
    let num_channels = channels.len();
    let frame_count = channels.first().map_or(0, Vec::len);

    // Build a mono mixdown for BPM analysis (cheap — runs once, only on cache miss).
    let mono_for_analysis: Vec<f32> = if num_channels <= 1 {
        channels.first().cloned().unwrap_or_default()
    } else {
        let scale = 1.0 / num_channels as f32;
        (0..frame_count)
            .map(|i| channels.iter().map(|c| c[i]).sum::<f32>() * scale)
            .collect()
    };

    // Detect wavetable frame size from vendor-specific RIFF chunks (pre-decode probe).
    let detected_frame_size = detect_wavetable_frame_size(full_path);

    let wav_data = Arc::new(modular_core::types::WavData::new(
        modular_core::types::SampleBuffer::from_samples(channels, file_sample_rate),
        detected_frame_size,
    ));

    // Extract RIFF metadata (re-open file for a clean read)
    let mut riff_file = std::fs::File::open(full_path).map_err(|e| {
        napi::Error::from_reason(format!(
            "Failed to open WAV for metadata: {} ({})",
            full_path.display(),
            e
        ))
    })?;
    let metadata = wav_metadata::extract(
        &mut riff_file,
        frame_count as u64,
        Some(full_path),
        Some(&mono_for_analysis),
    )
    .map_err(|e| {
        napi::Error::from_reason(format!(
            "Failed to extract WAV metadata from {}: {}",
            full_path.display(),
            e
        ))
    })?;

    let info = build_wav_load_info(
        path,
        num_channels as u32,
        frame_count as u32,
        &metadata,
        mtime_to_epoch_millis(mtime),
    );
    let entry = WavCacheEntry {
        data: wav_data,
        mtime,
        metadata,
    };
    Ok((entry, info))
}

impl WavCache {
    fn resolve_media_audio(
        &self,
        rel_path: &str,
    ) -> Result<(String, PathBuf, SystemTime, PathBuf)> {
        let relative = std::path::Path::new(rel_path);
        if relative.is_absolute()
            || relative
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return Err(napi::Error::from_reason(format!(
                "media path must stay inside the workspace: {rel_path}"
            )));
        }
        let key = format!("media:{rel_path}");
        let full_path = self.workspace_path.join(relative);
        let metadata = std::fs::metadata(&full_path).map_err(|e| {
            napi::Error::from_reason(format!(
                "media file not found: {} ({e})",
                full_path.display()
            ))
        })?;
        let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        Ok((key, full_path, mtime, self.workspace_path.clone()))
    }

    fn cached_info(&self, key: &str, mtime: SystemTime) -> Option<WavLoadInfo> {
        let entry = self.entries.get(key)?;
        (entry.mtime == mtime).then(|| {
            build_wav_load_info(
                key,
                entry.data.channel_count() as u32,
                entry.data.frame_count() as u32,
                &entry.metadata,
                mtime_to_epoch_millis(mtime),
            )
        })
    }

    /// Decode the audio track of a workspace media file, returning cached data
    /// if mtime hasn't changed. `None` means the file has no audio track. The
    /// entry is keyed `media:<path>`, which is also the path of the returned
    /// info, so a `Wav` built from it resolves to this entry.
    fn load_media_audio(&mut self, rel_path: &str) -> Result<Option<WavLoadInfo>> {
        let (key, full_path, mtime, _) = self.resolve_media_audio(rel_path)?;
        if let Some(info) = self.cached_info(&key, mtime) {
            return Ok(Some(info));
        }
        match decode_media_audio_file(&key, &full_path, mtime)? {
            Some((entry, info)) => {
                self.entries.insert(key, entry);
                Ok(Some(info))
            }
            None => {
                self.entries.remove(&key);
                Ok(None)
            }
        }
    }

    /// Load a WAV file, returning cached data if mtime hasn't changed.
    /// `path` is a workspace or built-in path (see `asset_file`), and is also
    /// the cache key a `Wav` parameter uses to find the decoded audio.
    fn load(&mut self, path: &str) -> Result<WavLoadInfo> {
        let full_path = self.asset_file(path)?;
        let metadata = std::fs::metadata(&full_path)
            .map_err(|e| napi::Error::from_reason(format!("cannot read {path} ({e})")))?;
        let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if let Some(info) = self.cached_info(path, mtime) {
            return Ok(info);
        }
        let (entry, info) = decode_wav_file(path, &full_path, mtime)?;
        self.entries.insert(path.to_string(), entry);
        Ok(info)
    }
}

pub struct PreloadWavTask {
    wav_cache: Arc<Mutex<WavCache>>,
    path: String,
}

impl Task for PreloadWavTask {
    type Output = WavLoadInfo;
    type JsValue = WavLoadInfo;

    fn compute(&mut self) -> Result<Self::Output> {
        let (full_path, mtime, expected_workspace) = {
            let cache = self.wav_cache.lock();
            let full_path = cache.asset_file(&self.path)?;
            let metadata = std::fs::metadata(&full_path).map_err(|e| {
                napi::Error::from_reason(format!("cannot read {} ({e})", self.path))
            })?;
            let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            if let Some(info) = cache.cached_info(&self.path, mtime) {
                return Ok(info);
            }
            (full_path, mtime, cache.workspace_path.clone())
        };

        let (entry, info) = decode_wav_file(&self.path, &full_path, mtime)?;
        let mut cache = self.wav_cache.lock();
        if self.path.starts_with(BUILTIN_PREFIX) || cache.workspace_path == expected_workspace {
            cache.entries.insert(self.path.clone(), entry);
        }
        Ok(info)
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
        let (key, full_path, mtime, expected_workspace) = {
            let cache = self.wav_cache.lock();
            let (key, full_path, mtime, workspace) = cache.resolve_media_audio(&self.path)?;
            if let Some(info) = cache.cached_info(&key, mtime) {
                return Ok(Some(info));
            }
            (key, full_path, mtime, workspace)
        };

        let decoded = decode_media_audio_file(&key, &full_path, mtime)?;
        let mut cache = self.wav_cache.lock();
        if cache.workspace_path == expected_workspace {
            match decoded {
                Some((entry, info)) => {
                    cache.entries.insert(key, entry);
                    return Ok(Some(info));
                }
                None => {
                    cache.entries.remove(&key);
                    return Ok(None);
                }
            }
        }
        Ok(decoded.map(|(_, info)| info))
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
        let (file, expected_workspace) = {
            let cache = self.wav_cache.lock();
            let file = cache.asset_file(&self.path)?;
            (file, cache.workspace_path.clone())
        };
        if let Some(cached) =
            self.drawing_cache
                .lock()
                .check_cached(&self.path, &file, self.need_morphs)?
        {
            return Ok(cached);
        }
        let (entry, info) =
            drawing_cache::decode_drawing_file(&self.path, &file, self.need_morphs)?;
        let workspace_matches = self.path.starts_with(BUILTIN_PREFIX)
            || self.wav_cache.lock().workspace_path == expected_workspace;
        if workspace_matches {
            self.drawing_cache.lock().insert(self.path.clone(), entry);
        }
        Ok(info)
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct PreparePatchTask {
    state: Arc<AudioState>,
    staged_patch: Arc<Mutex<Option<StagedPatch>>>,
    staged_prepare_gen: Arc<AtomicU64>,
    expected_gen: u64,
    submission: Option<PatchSubmission>,
    update_id: u64,
    sample_rate: u32,
    midi_devices: std::collections::HashSet<String>,
    wants_all_midi: bool,
}

impl Task for PreparePatchTask {
    type Output = PatchUpdateResult;
    type JsValue = PatchUpdateResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let Some(submission) = self.submission.take() else {
            return Ok(PatchUpdateResult {
                errors: vec![],
                update_id: self.update_id as f64,
            });
        };
        if self.staged_prepare_gen.load(Ordering::Acquire) != self.expected_gen {
            return Ok(PatchUpdateResult {
                errors: vec![],
                update_id: self.update_id as f64,
            });
        }
        match self.state.prepare_patch(submission) {
            Ok(prepared) => {
                let mut slot = self.staged_patch.lock();
                if self.staged_prepare_gen.load(Ordering::Acquire) == self.expected_gen {
                    *slot = Some(StagedPatch {
                        update_id: self.update_id,
                        sample_rate: self.sample_rate,
                        prepared,
                        midi_devices: std::mem::take(&mut self.midi_devices),
                        wants_all_midi: self.wants_all_midi,
                    });
                }
                Ok(PatchUpdateResult {
                    errors: vec![],
                    update_id: self.update_id as f64,
                })
            }
            Err(err) => Ok(PatchUpdateResult {
                errors: vec![err],
                update_id: self.update_id as f64,
            }),
        }
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi(object)]
pub struct WavLoopInfo {
    pub loop_type: String,
    pub start: f64,
    pub end: f64,
}

#[napi(object)]
pub struct WavCuePointInfo {
    pub position: f64,
    pub label: String,
}

#[napi(object)]
pub struct WavTimeSignature {
    pub num: u32,
    pub den: u32,
}

/// The DX7 voices in the bytes of a `.syx` file, in file order.
/// This is a pure function: no audio hardware or Synthesizer instance needed.
#[napi]
pub fn parse_syx(bytes: Buffer) -> Result<Vec<SyxVoiceInfo>> {
    syx_voices(&bytes).map_err(napi::Error::from_reason)
}

fn syx_voices(bytes: &[u8]) -> std::result::Result<Vec<SyxVoiceInfo>, String> {
    Ok(modular_core::dsp::mi::six_op::parse_syx(bytes)?
        .into_iter()
        .map(|v| SyxVoiceInfo {
            data: v.data(),
            name: v.name,
        })
        .collect())
}

/// One voice of a `.syx` file: its name, and its 128 packed bytes as hex.
#[napi(object)]
pub struct SyxVoiceInfo {
    pub name: String,
    pub data: String,
}

#[napi(object)]
pub struct WavLoadInfo {
    pub channels: u32,
    pub frame_count: u32,
    pub path: String,
    pub sample_rate: u32,
    pub duration: f64,
    pub bit_depth: u32,
    pub pitch: Option<f64>,
    pub playback: Option<String>,
    pub bpm: Option<f64>,
    pub beats: Option<u32>,
    pub time_signature: Option<WavTimeSignature>,
    /// Number of bars the sample spans, computed from BPM and time signature.
    /// E.g. an exact 2-bar loop is `2.0`; a 2.64-bar buffer is `2.64`. `None`
    /// when no BPM could be derived from any source.
    pub bar_count: Option<f64>,
    pub loops: Vec<WavLoopInfo>,
    pub cue_points: Vec<WavCuePointInfo>,
    /// File modification time, epoch milliseconds. Used as a cache-key hint so the
    /// DSL executor can invalidate params caches when the underlying WAV changes
    /// on disk. Falls back to 0.0 when the mtime can't be read.
    pub mtime: f64,
}

/// Information about a MIDI input port (for N-API)
#[napi(object)]
pub struct MidiInputInfo {
    pub name: String,
    pub index: u32,
}

/// New samples of a video tap, with the count to pass back as `since`.
#[napi(object, object_from_js = false)]
pub struct VideoTapChunk {
    pub head: u32,
    pub samples: Float32Array,
}

/// A finished recording. `dropped_samples > 0` means the disk writer could
/// not keep up with the stream and the file is shorter than the live take.
#[napi(object)]
pub struct RecordingResult {
    pub path: String,
    /// Samples lost to a full ring buffer (as f64: exact up to 2^53).
    pub dropped_samples: f64,
}

/// Result of a patch update, including any validation errors and the assigned update ID.
#[napi(object)]
pub struct PatchUpdateResult {
    pub errors: Vec<ApplyPatchError>,
    /// Unique ID for this update (as f64 since napi(object) doesn't support u64).
    pub update_id: f64,
}

/// Per-module audio-thread profile sample. `self_ns` excludes time spent
/// recursively pulling upstream params; `total_ns - self_ns` is that pull
/// cost. Counts cover one drain window.
#[napi(object)]
pub struct ModuleProfileSample {
    pub module_id: String,
    /// Time inside this module's own DSP, excluding recursive upstream pulls.
    pub self_ns: f64,
    /// Total time, including recursive upstream pulls.
    pub total_ns: f64,
    /// Calls to `ensure_processed_to` that advanced the per-block cursor.
    pub ensure_calls_did_work: u32,
    /// Sample slots processed in this window.
    pub samples_processed: u32,
    /// Processing mode of this module: "block" for acyclic subgraphs (whole
    /// block computed per call) or "sample" for modules inside feedback
    /// cycles (one sample per call). Sample-mode modules pay wrapper +
    /// profiler overhead per sample, not per block.
    pub mode: String,
}

/// Audio configuration for synthesizer initialization
#[napi(object)]
#[derive(Debug, Clone, Default)]
pub struct AudioConfigOptions {
    pub host_id: Option<String>,
    /// `None` follows the host's system default output.
    pub output_device_id: Option<String>,
    pub input_device_id: Option<String>,
    pub sample_rate: Option<u32>,
    pub buffer_size: Option<u32>,
}

struct StagedPatch {
    update_id: u64,
    sample_rate: u32,
    prepared: audio::PreparedPatch,
    midi_devices: std::collections::HashSet<String>,
    wants_all_midi: bool,
}

#[napi(js_name = "Synthesizer")]
pub struct Synthesizer {
    state: Arc<AudioState>,
    streams: Streams,
    midi_manager: Arc<MidiInputManager>,
    is_recording: bool,
    output_choice: OutputChoice,
    /// The settings the user chose, which the saved config holds. Every open
    /// on a device the poll finds comes back to them where the device allows.
    chosen_sample_rate: u32,
    chosen_buffer_size: Option<u32>,
    chosen_input_device_id: Option<String>,
    device_cache: AudioDeviceCache,
    /// The host the poll reads the system default output from, by host id.
    /// It lives across polls, since a PulseAudio host is a client connection
    /// to the sound server.
    default_poll_host: Option<(String, cpal::Host)>,
    fallback_warning: Option<String>,
    next_update_id: u64,
    wav_cache: Arc<Mutex<WavCache>>,
    drawing_cache: Arc<Mutex<drawing_cache::DrawingCache>>,
    link_enabled: bool,
    session_clock_config: Option<crate::session_clock::SessionClockConfig>,
    staged_patch: Arc<Mutex<Option<StagedPatch>>>,
    staged_prepare_gen: Arc<AtomicU64>,
}

#[napi]
impl Synthesizer {
    /// Create a new Synthesizer with optional audio configuration.
    /// If config is provided but invalid (device not found, sample rate unsupported),
    /// falls back to OS-preferred host and default devices.
    #[napi(constructor)]
    pub fn new(config: Option<AudioConfigOptions>) -> Result<Self> {
        panic_log::install_panic_hook();
        let config = config.unwrap_or_default();
        let device_cache = AudioDeviceCache::new();
        let mut fallback_warning: Option<String> = None;

        let plan = stream_resolve::resolve(
            &device_cache,
            stream_resolve::launch_request(&device_cache, &config, &mut fallback_warning),
        )?;
        if let Some(requested) = plan.unsupported_sample_rate {
            append_warning(
                &mut fallback_warning,
                &format!(
                    "Requested sample rate {}Hz not supported, using {}Hz. ",
                    requested, plan.sample_rate
                ),
            );
        }
        let output_choice =
            OutputChoice::opened(config.output_device_id.clone(), &plan.output_device_id);

        let midi_manager = Arc::new(MidiInputManager::new());
        let (state, streams) = streams::launch(plan, midi_manager.clone())?;
        println!(
            "Audio output: {} Hz, {} channels, host: {}",
            streams.sample_rate, streams.channels, streams.host_id
        );
        println!("Audio output stream started.");

        // A rate the connected output cannot run gives way to the one it
        // runs; the rate chosen for a device that is not connected waits for
        // that device.
        let chosen_sample_rate = config
            .sample_rate
            .filter(|_| matches!(output_choice, OutputChoice::Missing(_)))
            .unwrap_or(streams.sample_rate);

        Ok(Self {
            state,
            streams,
            midi_manager,
            is_recording: false,
            output_choice,
            chosen_sample_rate,
            chosen_buffer_size: config.buffer_size,
            chosen_input_device_id: chosen_input(config.input_device_id),
            device_cache,
            default_poll_host: None,
            fallback_warning,
            next_update_id: 0,
            wav_cache: Arc::new(Mutex::new(WavCache::new(PathBuf::new()))),
            drawing_cache: Arc::new(Mutex::new(drawing_cache::DrawingCache::default())),
            link_enabled: false,
            session_clock_config: None,
            staged_patch: Arc::new(Mutex::new(None)),
            staged_prepare_gen: Arc::new(AtomicU64::new(0)),
        })
    }

    #[napi]
    pub fn stop(&mut self) {
        self.state.request_stop();
    }

    /// Discard the queued patch update so the playing patch keeps running. The
    /// outcome surfaces in the transport snapshot: `last_cancelled_update_id`
    /// reports the discarded update, and nothing changes if the update already
    /// applied.
    #[napi]
    pub fn cancel_queued_update(&mut self) -> Result<()> {
        self.state.drain_garbage();
        self.state.send_command(GraphCommand::CancelQueuedUpdate)?;
        self.state.mark_queued_cancel();
        Ok(())
    }

    #[napi]
    pub fn is_stopped(&self) -> bool {
        self.state.is_stopped()
    }

    #[napi]
    pub fn sample_rate(&self) -> f32 {
        self.streams.sample_rate as f32
    }

    #[napi]
    pub fn channels(&self) -> u16 {
        self.streams.channels
    }

    #[napi]
    pub fn input_channels(&self) -> u16 {
        self.streams.input_channels
    }

    /// True if the audio callback caught a panic and is now emitting silence.
    /// Recovery requires destroying this Synthesizer and creating a new one,
    /// or calling `restart_audio()`. The panic payload + backtrace is written
    /// to the path returned by `panic_log_dir()`.
    #[napi]
    pub fn is_audio_thread_panicked(&self) -> bool {
        self.state.is_audio_thread_panicked()
    }

    /// Absolute path to the directory where panic logs are written. Matches
    /// Electron's `app.getPath('logs')` convention per OS:
    /// - macOS:   `~/Library/Logs/Shoreline/`
    /// - Linux:   `~/.config/Shoreline/logs/`
    /// - Windows: `%APPDATA%\Shoreline\logs\`
    #[napi]
    pub fn panic_log_dir(&self) -> String {
        panic_log::panic_log_dir().to_string_lossy().into_owned()
    }

    #[napi]
    pub fn get_scopes(&self) -> Vec<(ScopeBufferKey, Float32Array, ScopeStats)> {
        self.state.get_audio_buffers()
    }

    #[napi]
    pub fn update_scope(&self, keys: Vec<ScopeBufferKey>, update: ScopeControlUpdate) {
        self.state.update_scope(&keys, &update);
    }

    #[napi]
    pub fn auto_scale_scope(&self, keys: Vec<ScopeBufferKey>) -> ScopeAutoScaleResult {
        self.state.auto_scale_scope(&keys)
    }

    /// Snapshot every VU meter's current levels (per-channel RMS + windowed
    /// peak, in volts). Each read resets the peak windows. Returns empty
    /// while stopped.
    #[napi]
    pub fn get_vu_meters(&self) -> Vec<modular_core::types::VuMeterFrame> {
        self.state.get_vu_meter_frames()
    }

    /// The samples video tap `tap` has written since `since` (a `head` from an
    /// earlier call), or its latest few when `since` is omitted.
    #[napi]
    pub fn get_video_tap_chunk(&self, tap: u32, since: Option<u32>) -> Result<VideoTapChunk> {
        let chunk = video_tap::read_video_since(tap as usize, since).ok_or_else(|| {
            napi::Error::from_reason(format!(
                "video tap {tap} is out of range (0-{})",
                video_tap::MAX_VIDEO_TAPS - 1
            ))
        })?;
        Ok(VideoTapChunk {
            head: chunk.head,
            samples: Float32Array::new(chunk.samples),
        })
    }

    /// Drain the per-module profiler snapshot accumulated since the last
    /// call. Returns one entry per module instance that did work in that
    /// window. No-op (returns empty) when profiling is disabled.
    #[napi]
    pub fn get_module_profile(&self) -> Vec<ModuleProfileSample> {
        use modular_core::types::ProcessingMode;
        self.state
            .get_module_profile()
            .into_iter()
            .map(|(module_id, acc)| ModuleProfileSample {
                module_id,
                // u64 → f64: lossy past 2^53 ns (~104 days of accumulated time).
                // The UI drains on a 1 s cadence, so per-window values are far
                // below that ceiling. Revisit if the drain window is lengthened.
                self_ns: acc.self_ns as f64,
                total_ns: acc.total_ns as f64,
                ensure_calls_did_work: acc.ensure_calls_did_work,
                samples_processed: acc.samples_processed,
                mode: match acc.mode {
                    ProcessingMode::Block => "block".to_string(),
                    ProcessingMode::Sample => "sample".to_string(),
                },
            })
            .collect()
    }

    /// Turn per-module profiling on or off. Off by default. Disabled-cost is
    /// a single TLS bool read per `ensure_processed_to` did-work entry.
    #[napi]
    pub fn set_module_profiling_enabled(&self, enabled: bool) {
        self.state.set_module_profiling_enabled(enabled);
    }

    /// Profile only 1-of-N audio callbacks. `rate` of 1 means every
    /// callback; higher values reduce overhead proportionally at the cost
    /// of statistical smoothing in the UI.
    #[napi]
    pub fn set_module_profiling_sample_rate(&self, rate: u32) {
        self.state.set_module_profiling_sample_rate(rate);
    }

    /// Take a stamp for a patch update from the same counter
    /// `set_module_param` edits use. Take it when the update's source is read,
    /// and pass it to `update_patch`, which applies every edit made after it
    /// over the patch.
    #[napi]
    pub fn begin_patch_update(&self) -> f64 {
        self.state.begin_patch_update() as f64
    }

    fn strip_tempo_set(patch: &mut PatchGraph) -> bool {
        // `tempoSet` is a DSL-only flag, not a real Clock param (serde would
        // reject the unknown field). Strip it before `apply_param_edits`
        // validates any edited params against `$clock`.
        patch
            .modules
            .iter_mut()
            .find(|m| m.id == *ROOT_CLOCK_ID)
            .and_then(|root_clock| root_clock.params.as_object_mut())
            .and_then(|obj| obj.remove("tempoSet"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    }

    fn extract_transport_meta(patch: &PatchGraph, tempo_set: bool) -> Option<TransportMeta> {
        let root_clock = patch.modules.iter().find(|m| m.id == *ROOT_CLOCK_ID)?;
        let bpm = root_clock
            .params
            .get("tempo")
            .and_then(|v| v.as_f64())
            .unwrap_or(120.0);
        let numerator = root_clock
            .params
            .get("numerator")
            .and_then(|v| v.as_u64())
            .unwrap_or(4) as u32;
        let denominator = root_clock
            .params
            .get("denominator")
            .and_then(|v| v.as_u64())
            .unwrap_or(4) as u32;
        Some(TransportMeta {
            tempo: bpm,
            numerator,
            denominator,
            tempo_set,
        })
    }

    fn normalize_commit_timing(
        &self,
        trigger: Option<QueuedTrigger>,
        reset_clock: Option<bool>,
        at_bar: Option<f64>,
    ) -> (QueuedTrigger, bool, Option<f64>) {
        let reset_clock = reset_clock.unwrap_or(false);
        let trigger = trigger.unwrap_or(QueuedTrigger::Immediate);
        // `at_bar` applies only when a multiplayer session clock is active;
        // stripping it otherwise ensures `SettledPatch::immediate` and Link
        // `NextBar` quantization never misclassify a stray value.
        let at_bar = if self.session_clock_config.is_some() {
            at_bar.filter(|b| b.is_finite())
        } else {
            None
        };
        let trigger = if reset_clock && at_bar.is_none() && self.link_enabled {
            QueuedTrigger::NextBar
        } else {
            trigger
        };
        (trigger, reset_clock, at_bar)
    }

    pub(crate) fn clear_staged_patch(&self) {
        self.staged_prepare_gen.fetch_add(1, Ordering::AcqRel);
        *self.staged_patch.lock() = None;
    }

    /// `stamp` comes from `begin_patch_update`: every `set_module_param` edit
    /// made after it is applied on top of `patch`'s params, except where the
    /// edited params are no longer valid for the patch.
    #[napi]
    pub fn update_patch(
        &mut self,
        mut patch: PatchGraph,
        trigger: Option<QueuedTrigger>,
        reset_clock: Option<bool>,
        stamp: f64,
        at_bar: Option<f64>,
    ) -> PatchUpdateResult {
        // Any direct patch update supersedes a previously staged prepare.
        self.clear_staged_patch();
        // Drain deferred deallocations from the audio thread
        self.state.drain_garbage();

        let tempo_set = Self::strip_tempo_set(&mut patch);
        self.state.apply_param_edits(&mut patch, stamp as u64);
        let (trigger, reset_clock, at_bar) =
            self.normalize_commit_timing(trigger, reset_clock, at_bar);

        // Assign a unique update ID
        self.next_update_id += 1;
        let update_id = self.next_update_id;

        // Open this patch's MIDI devices proactively (early open is harmless). Closes
        // are deferred: a device the new patch drops is closed only once this update
        // is applied, so the still-playing patch keeps it until the swap. Then prune
        // any deferred closes whose update has since been applied on the audio thread.
        self.sync_midi_devices_from_patch(&patch, update_id);
        self.midi_manager
            .prune_disconnects(self.state.transport_meter.read_applied_update_id());

        // Extract tempo/time-signature from ROOT_CLOCK to carry to the audio thread.
        // The meter write and Link tempo push happen at apply time (see
        // `apply_patch_update`) so a queued update doesn't change tempo before its
        // patch swaps in.
        let transport_meta = Self::extract_transport_meta(&patch, tempo_set);

        let wav_data_snapshot = self.wav_cache.lock().snapshot();
        let drawing_data_snapshot = self.drawing_cache.lock().snapshot();
        let errors = self.state.handle_set_patch(PatchSubmission {
            graph: patch,
            sample_rate: self.streams.sample_rate as f32,
            trigger,
            update_id,
            wav_data: wav_data_snapshot,
            drawing_data: drawing_data_snapshot,
            transport_meta,
            reset_clock,
            at_bar,
        });

        PatchUpdateResult {
            errors,
            update_id: update_id as f64,
        }
    }

    /// Phase 1 of 2-phase session patch commit (synchronous): validate,
    /// construct all modules, settle connections/bounds, and run
    /// `prepare_resources` WITHOUT mutating the running audio engine.
    #[napi]
    pub fn prepare_patch(&mut self, mut patch: PatchGraph, stamp: f64) -> PatchUpdateResult {
        self.clear_staged_patch();
        self.state.drain_garbage();

        let tempo_set = Self::strip_tempo_set(&mut patch);
        self.state.apply_param_edits(&mut patch, stamp as u64);

        self.next_update_id += 1;
        let update_id = self.next_update_id;

        let (midi_devices, wants_all_midi) =
            midi::wanted_devices(patch.modules.iter().map(|module| {
                (
                    module.module_type.as_str(),
                    module.params.get("device").and_then(|v| v.as_str()),
                )
            }));
        let transport_meta = Self::extract_transport_meta(&patch, tempo_set);
        let sample_rate = self.streams.sample_rate;
        let wav_data = self.wav_cache.lock().snapshot();
        let drawing_data = self.drawing_cache.lock().snapshot();

        match self.state.prepare_patch(PatchSubmission {
            graph: patch,
            sample_rate: sample_rate as f32,
            trigger: QueuedTrigger::Immediate,
            update_id,
            wav_data,
            drawing_data,
            transport_meta,
            reset_clock: false,
            at_bar: None,
        }) {
            Ok(prepared) => {
                *self.staged_patch.lock() = Some(StagedPatch {
                    update_id,
                    sample_rate,
                    prepared,
                    midi_devices,
                    wants_all_midi,
                });
                PatchUpdateResult {
                    errors: vec![],
                    update_id: update_id as f64,
                }
            }
            Err(err) => PatchUpdateResult {
                errors: vec![err],
                update_id: update_id as f64,
            },
        }
    }

    /// Phase 1 of 2-phase session patch commit (off-thread): validates,
    /// constructs modules, and runs `prepare_resources` (FFT mipmaps,
    /// convolution IRs) on a background worker thread so the Electron main
    /// process event loop and network keepalives stay responsive.
    #[napi(ts_return_type = "Promise<PatchUpdateResult>")]
    pub fn prepare_patch_async(
        &mut self,
        mut patch: PatchGraph,
        stamp: f64,
    ) -> AsyncTask<PreparePatchTask> {
        let expected_gen = self.staged_prepare_gen.fetch_add(1, Ordering::AcqRel) + 1;
        *self.staged_patch.lock() = None;
        // `build_prepared_patch` drains deferred audio-thread garbage on the
        // worker thread so dropping large previous patch resources never stalls
        // the Electron main thread.

        let tempo_set = Self::strip_tempo_set(&mut patch);
        self.state.apply_param_edits(&mut patch, stamp as u64);

        self.next_update_id += 1;
        let update_id = self.next_update_id;

        let (midi_devices, wants_all_midi) =
            midi::wanted_devices(patch.modules.iter().map(|module| {
                (
                    module.module_type.as_str(),
                    module.params.get("device").and_then(|v| v.as_str()),
                )
            }));
        let transport_meta = Self::extract_transport_meta(&patch, tempo_set);
        let sample_rate = self.streams.sample_rate;
        let wav_data = self.wav_cache.lock().snapshot();
        let drawing_data = self.drawing_cache.lock().snapshot();

        AsyncTask::new(PreparePatchTask {
            state: Arc::clone(&self.state),
            staged_patch: Arc::clone(&self.staged_patch),
            staged_prepare_gen: Arc::clone(&self.staged_prepare_gen),
            expected_gen,
            submission: Some(PatchSubmission {
                graph: patch,
                sample_rate: sample_rate as f32,
                trigger: QueuedTrigger::Immediate,
                update_id,
                wav_data,
                drawing_data,
                transport_meta,
                reset_clock: false,
                at_bar: None,
            }),
            update_id,
            sample_rate,
            midi_devices,
            wants_all_midi,
        })
    }

    /// Phase 2 of 2-phase session patch commit: install the previously staged
    /// patch matching `update_id` onto the audio thread. Returns `true` if the
    /// staged patch was committed, or `false` if no matching staged patch is
    /// available (e.g. superseded, discarded, or sample rate changed), in which
    /// case the caller should fall back to `update_patch`.
    #[napi]
    pub fn commit_prepared_patch(
        &mut self,
        update_id: f64,
        trigger: Option<QueuedTrigger>,
        reset_clock: Option<bool>,
        at_bar: Option<f64>,
    ) -> Result<bool> {
        let target_id = update_id as u64;
        let staged = {
            let mut guard = self.staged_patch.lock();
            if guard.as_ref().is_some_and(|s| {
                s.update_id == target_id && s.sample_rate == self.streams.sample_rate
            }) {
                guard.take()
            } else {
                None
            }
        };
        let Some(staged) = staged else {
            return Ok(false);
        };
        let (trigger, reset_clock, at_bar) =
            self.normalize_commit_timing(trigger, reset_clock, at_bar);

        self.midi_manager.sync_devices(
            &staged.midi_devices,
            staged.wants_all_midi,
            staged.update_id,
        );
        self.midi_manager
            .prune_disconnects(self.state.transport_meter.read_applied_update_id());

        self.state
            .commit_prepared_patch(staged.prepared, trigger, reset_clock, at_bar)
            .map_err(|e| napi::Error::from_reason(e.message))?;
        Ok(true)
    }

    /// Drop any staged patch prepared by `prepare_patch` or
    /// `prepare_patch_async` (optionally scoped to `update_id`) without
    /// touching the running audio engine.
    #[napi]
    pub fn discard_prepared_patch(&mut self, update_id: Option<f64>) {
        match update_id {
            Some(id) => {
                let mut guard = self.staged_patch.lock();
                if guard.as_ref().is_some_and(|s| s.update_id == id as u64) {
                    self.staged_prepare_gen.fetch_add(1, Ordering::AcqRel);
                    *guard = None;
                }
            }
            None => {
                self.clear_staged_patch();
            }
        }
    }

    /// Load a WAV file into the cache, returning metadata about the loaded
    /// sample. `path` starts with `/`, the workspace root.
    #[napi]
    pub fn load_wav(&mut self, path: String) -> Result<WavLoadInfo> {
        self.wav_cache.lock().load(&path)
    }

    /// Decode a WAV file into the cache on a background worker thread so large
    /// files never block the Electron main process event loop or VM timeout.
    #[napi(ts_return_type = "Promise<WavLoadInfo>")]
    pub fn preload_wav(&self, path: String) -> AsyncTask<PreloadWavTask> {
        AsyncTask::new(PreloadWavTask {
            wav_cache: Arc::clone(&self.wav_cache),
            path,
        })
    }

    /// Decode the audio track of a workspace media file into the cache. `None`
    /// means the file has no audio track. The returned `path` is the key a `Wav`
    /// parameter uses to refer to the decoded audio.
    #[napi]
    pub fn load_media_audio(&mut self, path: String) -> Result<Option<WavLoadInfo>> {
        self.wav_cache.lock().load_media_audio(&path)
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

    /// Traces the SVG drawing at `path`, a workspace (`/...`) or bundled
    /// (`builtin/...`) path, into the cache unless it is there unchanged.
    /// Pairwise morph tables are only built when `blend` is `true` (defaulting
    /// to `true` when omitted). The returned reference names it in a patch.
    #[napi]
    pub fn load_drawing(
        &mut self,
        path: String,
        blend: Option<bool>,
    ) -> Result<drawing_cache::DrawingLoadInfo> {
        let file = self.wav_cache.lock().asset_file(&path)?;
        self.drawing_cache
            .lock()
            .load(&path, &file, blend.unwrap_or(true))
    }

    /// Trace an SVG drawing into the cache on a background worker thread.
    #[napi(ts_return_type = "Promise<DrawingLoadInfo>")]
    pub fn preload_drawing(
        &self,
        path: String,
        blend: Option<bool>,
    ) -> AsyncTask<PreloadDrawingTask> {
        AsyncTask::new(PreloadDrawingTask {
            wav_cache: Arc::clone(&self.wav_cache),
            drawing_cache: Arc::clone(&self.drawing_cache),
            path,
            need_morphs: blend.unwrap_or(true),
        })
    }

    /// The DX7 voices of a `.syx` file, in file order. `path` is a workspace
    /// (`/...`) or bundled (`builtin/...`) path.
    #[napi]
    pub fn load_syx(&self, path: String) -> Result<Vec<SyxVoiceInfo>> {
        let file = self.wav_cache.lock().asset_file(&path)?;
        let bytes = std::fs::read(&file)
            .map_err(|e| napi::Error::from_reason(format!("cannot read {path} ({e})")))?;
        syx_voices(&bytes).map_err(|e| napi::Error::from_reason(format!("{path}: {e}")))
    }

    /// Set the workspace root directory that WAV files and drawings load from.
    #[napi]
    pub fn set_wav_workspace(&mut self, workspace_path: String) {
        let workspace_path = PathBuf::from(workspace_path);
        let mut wav_cache = self.wav_cache.lock();
        if wav_cache.workspace_path != workspace_path {
            self.drawing_cache.lock().forget_workspace();
        }
        wav_cache.set_workspace_path(workspace_path);
    }

    /// Set the folder holding the assets bundled with the app, which
    /// `builtin/...` paths name.
    #[napi]
    pub fn set_builtin_assets(&mut self, builtin_path: String) {
        self.wav_cache
            .lock()
            .set_builtin_path(PathBuf::from(builtin_path));
    }

    /// Get the list of currently cached WAV file paths.
    #[napi]
    pub fn get_wav_cache_snapshot(&self) -> Vec<String> {
        self.wav_cache.lock().entries.keys().cloned().collect()
    }

    /// Change one module's params without a patch update, keeping its running
    /// state. Each op is `{ op: 'set' | 'insert' | 'remove', path, value }`.
    /// An edit cannot connect a cable, but removing an item can drop one.
    #[napi]
    pub fn set_module_param(
        &self,
        module_id: String,
        module_type: String,
        ops: serde_json::Value,
    ) -> Result<()> {
        let ops = param_edits::ParamOp::parse_edit(ops).map_err(napi::Error::from_reason)?;
        if ops.is_empty() {
            return Ok(());
        }
        let rebuilt = self
            .state
            .edit_module(
                module_id,
                module_type.clone(),
                ops,
                self.streams.sample_rate as f32,
            )
            .map_err(napi::Error::from_reason)?;

        // Reconcile editor state of the playing patch to the new params
        // (no-op for stateless types and for edits that landed only in a
        // queued patch).
        let state_builder = modular_core::dsp::get_module_state_builders()
            .get(&module_type)
            .copied();
        if let (Some(builder), Some(landed)) =
            (state_builder, rebuilt.iter().find(|edited| !edited.queued))
        {
            self.state
                .refresh_single_module_state(landed.id.clone(), builder(&landed.params));
        }
        for edited in rebuilt {
            self.state
                .send_module_update(edited.id, edited.module, edited.update_id);
        }
        Ok(())
    }

    /// The params of each of `module_ids` in the patch that is playing, or
    /// that an update applying at once is about to play, with every edit
    /// made since. Ids the patch has no module for are left out.
    #[napi]
    pub fn get_module_params(&self, module_ids: Vec<String>) -> HashMap<String, serde_json::Value> {
        self.state.module_params(&module_ids)
    }

    /// Snapshot of the live patch's first-class slots, mixer, and control groups.
    #[napi]
    pub fn get_patch_structure(&self) -> Option<modular_core::types::PatchStructureSnapshot> {
        self.state.get_patch_structure()
    }

    /// Try to apply an isolated per-slot update on the audio thread with its
    /// own quantization trigger (`Immediate`, `NextBeat`, `NextBar`, or `atBar`).
    /// Returns `true` if applied via the isolated audio-thread slot path, or
    /// `false` when the slot's topology/boundary changed and the caller should
    /// fall back to `update_patch`.
    #[napi]
    pub fn update_slot(
        &self,
        slot_id: String,
        modules: Vec<modular_core::types::ModuleSpec>,
        trigger: Option<QueuedTrigger>,
        at_bar: Option<f64>,
    ) -> Result<bool> {
        let wav_data = self.wav_cache.lock().snapshot();
        self.state
            .try_apply_slot_update(
                &slot_id,
                &modules,
                self.streams.sample_rate as f32,
                &wav_data,
                trigger.unwrap_or(QueuedTrigger::Immediate),
                at_bar,
            )
            .map_err(napi::Error::from_reason)
    }

    /// Update a mixer strip's mute/solo flags in the live patch structure and
    /// push the resulting `$signal` gate updates to the audio thread.
    #[napi]
    pub fn set_mixer_mute_solo(
        &self,
        key: String,
        mute: Option<bool>,
        solo: Option<bool>,
    ) -> Result<HashMap<String, bool>> {
        let (gates, rebuilt) = self
            .state
            .edit_mixer_mute_solo(&key, mute, solo, self.streams.sample_rate as f32)
            .map_err(napi::Error::from_reason)?;
        for edited in rebuilt {
            self.state
                .send_module_update(edited.id, edited.module, edited.update_id);
        }
        Ok(gates)
    }

    /// Extract MIDI device names from patch modules and sync connections.
    /// `update_id` tags any deferred closes so they only take effect once this
    /// update is applied on the audio thread (see `MidiInputManager`).
    fn sync_midi_devices_from_patch(&self, patch: &PatchGraph, update_id: u64) {
        let (devices, wants_all_devices) =
            midi::wanted_devices(patch.modules.iter().map(|module| {
                (
                    module.module_type.as_str(),
                    module.params.get("device").and_then(|v| v.as_str()),
                )
            }));
        self.midi_manager
            .sync_devices(&devices, wants_all_devices, update_id);
    }

    #[napi]
    pub fn start_recording(&mut self, path: Option<String>) -> Result<String> {
        if self.is_recording {
            return Err(napi::Error::from_reason(
                "Recording is already in progress".to_string(),
            ));
        }
        match self.state.start_recording(path) {
            Ok(p) => {
                self.is_recording = true;
                Ok(p)
            }
            Err(e) => Err(e),
        }
    }

    #[napi]
    pub fn stop_recording(&mut self) -> Result<Option<RecordingResult>> {
        if !self.is_recording {
            return Err(napi::Error::from_reason(
                "No recording is in progress".to_string(),
            ));
        }
        match self.state.stop_recording() {
            Ok(finished) => {
                self.is_recording = false;
                Ok(finished.map(|f| RecordingResult {
                    path: f.path.to_string_lossy().to_string(),
                    // f64 carries counts exactly up to 2^53 — far past any
                    // real recording length — and maps to a plain JS number.
                    dropped_samples: f.dropped_samples as f64,
                }))
            }
            Err(e) => Err(e),
        }
    }

    #[napi]
    pub fn is_recording(&self) -> bool {
        self.is_recording
    }

    #[napi]
    pub fn get_health(&self) -> AudioBudgetSnapshot {
        self.state.take_audio_thread_budget_snapshot_and_reset()
    }

    /// Drain deferred deallocations from the audio thread. The RT audio thread
    /// cannot free memory itself, so it pushes old resources onto a lock-free
    /// garbage queue. Call this periodically from the main thread to drop them.
    #[napi]
    pub fn drain_garbage(&self) {
        self.state.drain_garbage();
    }

    /// Serialized straight from the shared snapshot `Arc`, so the poll never
    /// deep-clones the per-module JSON map on the Rust side.
    #[napi(ts_return_type = "Record<string, any>")]
    pub fn get_module_states<'env>(
        &self,
        env: &'env napi::Env,
    ) -> Result<napi::bindgen_prelude::Unknown<'env>> {
        env.to_js_value(&*self.state.get_module_states())
    }

    #[napi]
    pub fn get_transport_state(&self) -> TransportSnapshot {
        self.state.get_transport_state()
    }

    #[napi]
    pub fn enable_link(&mut self, enabled: bool) -> Result<()> {
        if enabled {
            // Ableton Link is disabled while a multiplayer session clock is active.
            if self.session_clock_config.is_some() {
                return Ok(());
            }
            // Start at the last known tempo so toggling Link doesn't reset
            // the session BPM.
            self.enable_link_at(self.state.transport_meter.read_bpm())
        } else {
            self.set_link(None)
        }
    }

    /// Join Link at `bpm`, the tempo a session with no other peers starts at.
    fn enable_link_at(&mut self, bpm: f64) -> Result<()> {
        if self.session_clock_config.is_some() || self.link_enabled {
            return Ok(());
        }
        // Construct + enable on the main thread. Per Ableton's documentation
        // (`Link.hpp`: "Realtime-safe: no" on `enable()`), construction and
        // enable cannot run on the audio thread without risking glitches.
        let link = rusty_link::AblLink::new(bpm);
        link.enable(true);
        link.enable_start_stop_sync(true);
        self.set_link(Some(Box::new(crate::link::LinkResources {
            link,
            host_time_filter: rusty_link::HostTimeFilter::new(),
            session_state: rusty_link::SessionState::new(),
        })))
    }

    fn set_link(&mut self, resources: Option<Box<crate::link::LinkResources>>) -> Result<()> {
        let enabled = resources.is_some();
        if self.link_enabled == enabled {
            return Ok(());
        }
        self.state.send_command(GraphCommand::SetLink(resources))?;
        self.link_enabled = enabled;
        self.state.transport_meter.write_link_state(enabled, 0);
        Ok(())
    }

    /// Install or clear the networked session clock on the audio thread.
    #[napi]
    pub fn set_session_clock(
        &mut self,
        config: Option<crate::session_clock::SessionClockConfig>,
    ) -> Result<()> {
        let valid = config.filter(crate::session_clock::SessionClockConfig::is_valid);
        if valid.is_some() && self.link_enabled {
            self.set_link(None)?;
        }
        let was_active = self.session_clock_config.is_some();
        self.state
            .send_command(GraphCommand::SetSessionClock(valid))?;
        self.session_clock_config = valid;
        match valid {
            Some(cfg) if !was_active => {
                // Only seed the meter on off -> on transition so periodic clock
                // offset refinements don't clobber live bar/pending-start state.
                self.state
                    .transport_meter
                    .write_session_clock(true, cfg.origin_bar, false);
            }
            Some(_) => {}
            None => {
                self.state
                    .transport_meter
                    .write_session_clock(false, 0.0, false);
            }
        }
        Ok(())
    }

    // =========================================================================
    // Audio Device Management
    // =========================================================================

    /// Re-enumerate audio devices. The devices this synthesizer's running
    /// streams have open stay listed even where ALSA cannot report them while
    /// open; a device whose stream ended is listed only if it still is. JACK is
    /// re-read only with `rescan_jack`, and never while a JACK stream runs,
    /// whose clients a rescan would collide with.
    #[napi]
    pub fn refresh_device_cache(&mut self, rescan_jack: Option<bool>) {
        let keep: Vec<&str> = self.streams.open_device_ids().collect();
        let rescan_jack =
            rescan_jack.unwrap_or(false) && self.streams.host_id != audio::JACK_HOST_ID;
        self.device_cache.refresh(&keep, rescan_jack);
    }

    /// Get the full device cache snapshot
    #[napi]
    pub fn get_device_cache(&self) -> DeviceCacheSnapshot {
        let hosts = self
            .device_cache
            .hosts
            .iter()
            .map(|h| HostDeviceInfo {
                host_id: h.id.clone(),
                host_name: h.name.clone(),
                output_devices: self.device_cache.output_devices_for_host(&h.id),
                input_devices: self.device_cache.input_devices_for_host(&h.id),
            })
            .collect();

        DeviceCacheSnapshot { hosts }
    }

    /// Get the current audio state (host, devices, sample rate, etc.)
    #[napi]
    pub fn get_current_audio_state(&self) -> CurrentAudioState {
        let streams = &self.streams;
        let output_device_name = self.device_cache.output_name(&streams.output_device_id);
        let input_device_name = streams
            .input_device_id
            .as_deref()
            .and_then(|id| self.device_cache.input_name(id));

        CurrentAudioState {
            host_id: streams.host_id.clone(),
            output_device_id: streams.output_device_id.clone(),
            chosen_output_device_id: self.output_choice.device_id(&streams.output_device_id),
            chosen_sample_rate: self.chosen_sample_rate,
            chosen_buffer_size: self.chosen_buffer_size,
            chosen_input_device_id: self.chosen_input_device_id.clone(),
            output_device_name,
            input_device_id: streams.input_device_id.clone(),
            input_device_name,
            sample_rate: streams.sample_rate,
            buffer_size: streams.buffer_size,
            output_channels: streams.channels,
            input_channels: streams.input_channels,
            fallback_warning: self.fallback_warning.clone(),
        }
    }

    /// Recreate both input and output streams with new device/config
    /// This is the primary way to change audio devices after initialization.
    /// An `output_device_id` of `None` opens the system default output of
    /// `host_id` (the current host when `None`) and keeps following it (see
    /// `poll_devices`). The engine carries on when the sample rate
    /// and buffer size stay the same; otherwise a new engine starts stopped
    /// and empty.
    #[napi]
    pub fn recreate_streams(
        &mut self,
        output_device_id: Option<String>,
        sample_rate: u32,
        buffer_size: Option<u32>,
        input_device_id: Option<String>,
        host_id: Option<String>,
    ) -> Result<StreamsChange> {
        let input_device_id = chosen_input(input_device_id);
        let listed = output_device_id
            .clone()
            .filter(|id| self.device_cache.find_output_device(id).is_some());
        let target = match listed {
            Some(id) => id,
            None => {
                let host_id = host_id.unwrap_or_else(|| self.streams.host_id.clone());
                self.default_output_id(&host_id).ok_or_else(|| {
                    napi::Error::from_reason(format!(
                        "Host '{}' has no default output device",
                        host_id
                    ))
                })?
            }
        };
        // A chosen output that is not connected keeps these settings for when
        // it is; until then the system default plays at them where it allows.
        let fit = if output_device_id.is_some() && output_device_id.as_ref() != Some(&target) {
            Fit::Closest {
                sample_rate,
                fallback: (sample_rate, buffer_size),
            }
        } else {
            Fit::Exact { sample_rate }
        };
        let change = self.open(OpenRequest {
            output: OutputTarget::Listed(target),
            buffer_size,
            input_device_id: input_device_id.clone(),
            fit,
        })?;
        self.output_choice = OutputChoice::opened(output_device_id, &self.streams.output_device_id);
        if let OutputChoice::Missing(missing) = &self.output_choice {
            self.fallback_warning = Some(missing_output_warning(&missing.id));
        }
        self.chosen_sample_rate = sample_rate;
        self.chosen_buffer_size = buffer_size;
        self.chosen_input_device_id = input_device_id;
        Ok(change)
    }

    /// The id of `host_id`'s system default output, with the device cache
    /// refreshed first when it does not list that device yet.
    fn default_output_id(&mut self, host_id: &str) -> Option<String> {
        let id = system_default_output_id(&host_for_id(host_id)?)?;
        if self.device_cache.find_output_device(&id).is_none() {
            self.refresh_device_cache(None);
        }
        Some(id)
    }

    /// Restart the audio streams using the current device/sample-rate/buffer-size
    /// settings. A panicked engine never moves to new streams, so this builds
    /// a fresh `AudioState` whose `audio_thread_panicked` flag starts false.
    /// Call this after `is_audio_thread_panicked()` returns true to recover.
    #[napi]
    pub fn restart_audio(&mut self) -> Result<()> {
        let streams = &self.streams;
        let request = OpenRequest {
            output: OutputTarget::Listed(streams.output_device_id.clone()),
            buffer_size: streams.buffer_size,
            input_device_id: streams.input_device_id.clone(),
            fit: Fit::Exact {
                sample_rate: streams.sample_rate,
            },
        };
        self.open(request).map(|_| ())
    }

    /// Keep the streams on devices that can play: while following the system
    /// default, move to the device the system now makes its default; move to
    /// a chosen output once it is connected; and when the output's or input's
    /// stream has stopped (its device unplugged or reset), reopen it once the
    /// device is back. The engine keeps playing wherever the device runs at
    /// its sample rate and buffer size. Returns what changed, or `None` when
    /// nothing did. Cheap enough to poll every second.
    #[napi]
    pub fn poll_devices(&mut self) -> Option<DeviceReport> {
        device_poll::poll(self)
    }

    // =========================================================================
    // MIDI Device Management
    // =========================================================================

    /// List all available MIDI input ports
    #[napi]
    pub fn list_midi_inputs(&self) -> Vec<MidiInputInfo> {
        MidiInputManager::list_ports()
            .into_iter()
            .map(|p| MidiInputInfo {
                name: p.name,
                index: p.index as u32,
            })
            .collect()
    }

    /// Get the currently connected MIDI input port name (first port for backward compatibility)
    #[napi]
    pub fn get_midi_input_name(&self) -> Option<String> {
        self.midi_manager.connected_port()
    }

    /// Get all currently connected MIDI input port names
    #[napi]
    pub fn get_midi_input_names(&self) -> Vec<String> {
        self.midi_manager.connected_ports()
    }

    /// Connect to a MIDI input port by name (for manual/backward-compatible use)
    #[napi]
    pub fn set_midi_input(&self, port_name: Option<String>) -> Result<()> {
        match port_name {
            None => {
                self.midi_manager.disconnect_all();
                println!("[MIDI] All inputs disconnected");
                Ok(())
            }
            Some(name) => {
                self.midi_manager
                    .connect(&name)
                    .map_err(napi::Error::from_reason)?;
                Ok(())
            }
        }
    }

    /// Open MIDI inputs the patch wants that aren't open: the devices it
    /// names, or every input while a MIDI module names none (except on
    /// Windows). Call it periodically to pick up controllers as they are
    /// plugged in.
    #[napi]
    pub fn try_reconnect_midi(&self) {
        self.midi_manager.try_reconnect();
    }

    /// Play a note on the computer keyboard device; velocity 0 ends it.
    #[napi]
    pub fn send_keyboard_note(&self, note: u32, velocity: u32) -> Result<()> {
        if note > 127 || velocity > 127 {
            return Err(napi::Error::from_reason(format!(
                "Invalid keyboard note: {note} at velocity {velocity}"
            )));
        }
        let status = if velocity > 0 { 0x90 } else { 0x80 };
        self.midi_manager
            .push_keyboard(&[status, note as u8, velocity as u8]);
        Ok(())
    }

    /// Close any MIDI devices whose deferred disconnect is now safe (their patch
    /// update has been applied on the audio thread). Called periodically from the
    /// main process so a device a patch dropped still closes even if no further
    /// patch updates arrive. Idempotent.
    #[napi]
    pub fn prune_disconnected_midi(&self) {
        self.midi_manager
            .prune_disconnects(self.state.transport_meter.read_applied_update_id());
    }
}

/// Validate a PatchGraph against the module schemas.
///
/// Returns an array of validation errors (empty = valid).
/// This is a pure function: no audio hardware or Synthesizer instance needed.
#[napi]
pub fn validate_patch_graph(
    patch: modular_core::types::PatchGraph,
) -> Vec<crate::validation::ValidationError> {
    let schemas = schema();
    match crate::validation::validate_patch(&patch, &schemas) {
        Ok(()) => vec![],
        Err(errors) => errors,
    }
}

// Re-export for use in audio.rs
pub(crate) use params_cache::deserialize_params;

/// Voices a piano roll records.
#[napi]
pub const MAX_PIANOROLL_LANES: u32 = modular_core::dsp::utilities::pianoroll::MAX_ROLL_LANES as u32;

/// Shortest history a piano roll takes, in bars.
#[napi]
pub const MIN_PIANOROLL_HISTORY: f64 = modular_core::dsp::utilities::pianoroll::MIN_HISTORY;

/// Bars a piano roll looks back when `history` is unset.
#[napi]
pub const DEFAULT_PIANOROLL_HISTORY: f64 = modular_core::dsp::utilities::pianoroll::DEFAULT_HISTORY;

/// Longest repeat, in bars, a pattern's piano roll shows whole.
#[napi]
pub const MAX_SHOWN_REPEAT: u32 = modular_core::dsp::seq::pianoroll::MAX_REPEAT as u32;

/// One note of a pattern's piano roll, in the pattern's cycles.
#[napi(object)]
pub struct PianorollPatternNote {
    pub start: f64,
    pub end: f64,
    /// Semitones from `c4`, to the nearest key.
    pub semitone: f64,
}

/// A stretch over which the same notes sound, a chord or a lone note, named
/// in mini-notation.
#[napi(object)]
pub struct PianorollChord {
    pub start: f64,
    pub end: f64,
    pub name: String,
}

/// What a piano roll draws of a `$cycle`'s pattern: the notes of one period,
/// which repeats from the ribbon's offset for as long as the ribbon runs.
#[napi(object)]
pub struct PianorollPattern {
    /// The ribbon the clock folds into: its offset and length in cycles.
    pub ribbon_offset: f64,
    pub ribbon_length: f64,
    /// How long the repeating stretch is, in cycles; it fills the ribbon a
    /// whole number of times.
    pub period: f64,
    /// The notes starting in the first period.
    pub notes: Vec<PianorollPatternNote>,
    pub chords: Vec<PianorollChord>,
}

/// The notes a `$cycle` with these params plays, for the editor's piano roll.
/// `None` when the params don't make a `$cycle`, or its ribbon holds more
/// notes than a roll takes.
#[napi]
pub fn pianoroll_pattern(params: serde_json::Value) -> Option<PianorollPattern> {
    use modular_core::dsp::seq::{pianoroll::pattern_roll, seq::SeqParams};
    let params = deserialize_params("$cycle", params, true)
        .ok()?
        .params
        .into_any()
        .downcast::<SeqParams>()
        .ok()?;
    let roll = pattern_roll(&params)?;
    Some(PianorollPattern {
        ribbon_offset: roll.ribbon.0,
        ribbon_length: roll.ribbon.1,
        period: roll.period,
        notes: roll
            .notes
            .into_iter()
            .map(|n| PianorollPatternNote {
                start: n.start,
                end: n.end,
                semitone: n.semitone,
            })
            .collect(),
        chords: roll
            .chords
            .into_iter()
            .map(|c| PianorollChord {
                start: c.start,
                end: c.end,
                name: c.name,
            })
            .collect(),
    })
}

#[napi(object)]
pub struct DeriveLaneCountResult {
    pub lane_count: Option<u32>,
    pub errors: Option<Vec<DeriveLaneCountError>>,
}

#[napi(object)]
pub struct DeriveLaneCountError {
    pub message: String,
    pub params: Vec<String>,
}

/// Derive the output lane count for a module from its params JSON.
///
/// Returns a structured result with either the derived lane count or
/// error information when deserialization fails.
/// This uses the cache, so it also warms the cache for subsequent apply_patch calls.
#[napi]
pub fn derive_lane_count(module_type: String, params: serde_json::Value) -> DeriveLaneCountResult {
    match deserialize_params(&module_type, params, true) {
        Ok(d) => DeriveLaneCountResult {
            lane_count: Some(d.lane_count as u32),
            errors: None,
        },
        Err(e) => {
            let param_errors = e.into_errors();
            DeriveLaneCountResult {
                lane_count: None,
                errors: Some(
                    param_errors
                        .into_iter()
                        .map(|err| DeriveLaneCountError {
                            message: err.message,
                            params: if err.field.is_empty() {
                                vec![]
                            } else {
                                vec![err.field]
                            },
                        })
                        .collect(),
                ),
            }
        }
    }
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod detect_wavetable_tests {
    use super::detect_wavetable_frame_size;
    use std::io::Write;
    use std::path::PathBuf;

    fn write_u32_le(buf: &mut Vec<u8>, val: u32) {
        buf.extend_from_slice(&val.to_le_bytes());
    }

    fn write_i32_le(buf: &mut Vec<u8>, val: i32) {
        buf.extend_from_slice(&val.to_le_bytes());
    }

    /// Build a minimal WAV-like RIFF header. Chunks are appended by callers.
    fn riff_header() -> Vec<u8> {
        let mut buf = Vec::new();
        buf.extend_from_slice(b"RIFF");
        write_u32_le(&mut buf, 0); // placeholder size (detector doesn't use it)
        buf.extend_from_slice(b"WAVE");
        buf
    }

    /// Append a chunk with the given 4-byte id and payload. Pads to even length.
    fn append_chunk(buf: &mut Vec<u8>, id: &[u8; 4], payload: &[u8]) {
        buf.extend_from_slice(id);
        write_u32_le(buf, payload.len() as u32);
        buf.extend_from_slice(payload);
        if payload.len() % 2 == 1 {
            buf.push(0);
        }
    }

    /// Fill in the RIFF size field with the actual byte count.
    fn fix_riff_size(buf: &mut [u8]) {
        let riff_size = (buf.len() - 8) as u32;
        buf[4..8].copy_from_slice(&riff_size.to_le_bytes());
    }

    /// Write bytes to a unique temp file and return the path (test helper).
    fn write_temp_file(name: &str, bytes: &[u8]) -> PathBuf {
        let mut path = std::env::temp_dir();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        path.push(format!(
            "modular_detect_wavetable_{}_{}_{}.wav",
            name,
            std::process::id(),
            nanos
        ));
        let mut f = std::fs::File::create(&path).expect("create temp file");
        f.write_all(bytes).expect("write temp file");
        f.flush().expect("flush temp file");
        path
    }

    /// Append a minimal fmt chunk so a hypothetical decoder could still open the file.
    fn append_fmt(buf: &mut Vec<u8>) {
        let mut payload = Vec::new();
        // PCM format, 1 channel, 44100 Hz, byte_rate, block_align, 16 bits
        payload.extend_from_slice(&1u16.to_le_bytes()); // audio format
        payload.extend_from_slice(&1u16.to_le_bytes()); // channels
        payload.extend_from_slice(&44100u32.to_le_bytes()); // sample rate
        payload.extend_from_slice(&(44100u32 * 2).to_le_bytes()); // byte rate
        payload.extend_from_slice(&2u16.to_le_bytes()); // block align
        payload.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
        append_chunk(buf, b"fmt ", &payload);
    }

    #[test]
    fn clm_chunk_detected() {
        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"clm ", b"<!>2048 10000000 wavetable Test");
        fix_riff_size(&mut buf);

        let path = write_temp_file("clm", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Some(2048));
    }

    #[test]
    fn clm_chunk_odd_size_padded() {
        // Payload length is odd (31 bytes) to exercise the padding branch.
        let payload = b"<!>512 foo bar baz wavetable!!"; // 30 bytes
        assert_eq!(payload.len(), 30);
        let mut odd_payload = payload.to_vec();
        odd_payload.push(b'x'); // now 31 bytes
        let mut buf = riff_header();
        append_chunk(&mut buf, b"clm ", &odd_payload);
        fix_riff_size(&mut buf);

        let path = write_temp_file("clm_odd", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Some(512));
    }

    #[test]
    fn uhwt_chunk_detected() {
        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"uhWT", &[0xDE, 0xAD, 0xBE, 0xEF]);
        fix_riff_size(&mut buf);

        let path = write_temp_file("uhwt", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Some(2048));
    }

    #[test]
    fn srge_chunk_version1_detected() {
        let mut payload = Vec::new();
        write_i32_le(&mut payload, 1); // version
        write_i32_le(&mut payload, 1024); // frame_size
        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"srge", &payload);
        fix_riff_size(&mut buf);

        let path = write_temp_file("srge_v1", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Some(1024));
    }

    #[test]
    fn srge_chunk_version2_keeps_scanning_and_returns_none_if_no_other_match() {
        let mut payload = Vec::new();
        write_i32_le(&mut payload, 2); // version != 1 → skip
        write_i32_le(&mut payload, 1024);
        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"srge", &payload);
        fix_riff_size(&mut buf);

        let path = write_temp_file("srge_v2", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, None);
    }

    #[test]
    fn srge_v2_followed_by_clm_keeps_scanning_and_finds_clm() {
        let mut payload = Vec::new();
        write_i32_le(&mut payload, 2); // version != 1 → skip
        write_i32_le(&mut payload, 999);
        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"srge", &payload);
        append_chunk(&mut buf, b"clm ", b"<!>4096 extra stuff");
        fix_riff_size(&mut buf);

        let path = write_temp_file("srge_then_clm", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Some(4096));
    }

    #[test]
    fn no_known_chunks_returns_none() {
        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"data", &[0u8; 16]);
        fix_riff_size(&mut buf);

        let path = write_temp_file("no_match", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, None);
    }

    #[test]
    fn non_wav_file_returns_none() {
        let path = write_temp_file("not_wav", b"This is not a WAV file at all.");
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, None);
    }

    #[test]
    fn empty_file_returns_none() {
        let path = write_temp_file("empty", &[]);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, None);
    }

    #[test]
    fn missing_file_returns_none() {
        let mut path = std::env::temp_dir();
        path.push("modular_detect_wavetable_definitely_does_not_exist.wav");
        assert_eq!(detect_wavetable_frame_size(&path), None);
    }

    #[test]
    fn truncated_chunk_header_returns_none() {
        // RIFF header + partial chunk header (only 4 bytes instead of 8) → EOF mid-walk.
        let mut buf = riff_header();
        buf.extend_from_slice(b"clm ");
        fix_riff_size(&mut buf);

        let path = write_temp_file("truncated", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, None);
    }

    #[test]
    fn clm_without_prefix_returns_none() {
        // Payload doesn't start with "<!>" → no parseable frame size, keep scanning,
        // no other known chunks → None.
        let mut buf = riff_header();
        append_chunk(&mut buf, b"clm ", b"no prefix here");
        fix_riff_size(&mut buf);

        let path = write_temp_file("clm_no_prefix", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, None);
    }

    #[test]
    fn clm_zero_frame_size_keeps_scanning() {
        // A `clm ` payload with frame_size 0 should be rejected and scanning continue.
        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"clm ", b"<!>0 10000000 wavetable Zero");
        fix_riff_size(&mut buf);

        let path = write_temp_file("clm_zero", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, None);

        // Same zero-valued `clm ` followed by a valid srge v1 → scanning should continue
        // and return the srge frame size.
        let mut srge_payload = Vec::new();
        write_i32_le(&mut srge_payload, 1);
        write_i32_le(&mut srge_payload, 1024);
        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"clm ", b"<!>0 10000000 wavetable Zero");
        append_chunk(&mut buf, b"srge", &srge_payload);
        fix_riff_size(&mut buf);

        let path = write_temp_file("clm_zero_then_srge", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Some(1024));
    }

    #[test]
    fn clm_truncated_number_keeps_scanning() {
        // The detector reads at most 256 bytes of the `clm ` payload. If `<!>` is
        // followed by a digit run that fills the entire 256-byte read (no non-digit
        // terminator seen), the number may be truncated — the detector must not return
        // a potentially-wrong value and must keep scanning.

        // Build a payload: "<!>" + 300 ASCII digits. After stripping "<!>", the
        // first 253 bytes of the 256-byte read window are all digits, so digits.len()
        // == stripped.len() → possibly-truncated → fall through.
        let mut long_digits_payload = Vec::new();
        long_digits_payload.extend_from_slice(b"<!>");
        long_digits_payload.extend(std::iter::repeat_n(b'1', 300));

        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"clm ", &long_digits_payload);
        fix_riff_size(&mut buf);

        let path = write_temp_file("clm_truncated_num", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, None);

        // Same truncated `clm ` followed by a valid srge v1 frame_size=512 → must
        // keep scanning past the truncated clm and return 512.
        let mut srge_payload = Vec::new();
        write_i32_le(&mut srge_payload, 1);
        write_i32_le(&mut srge_payload, 512);
        let mut buf = riff_header();
        append_fmt(&mut buf);
        append_chunk(&mut buf, b"clm ", &long_digits_payload);
        append_chunk(&mut buf, b"srge", &srge_payload);
        fix_riff_size(&mut buf);

        let path = write_temp_file("clm_truncated_num_then_srge", &buf);
        let result = detect_wavetable_frame_size(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Some(512));
    }
}

#[cfg(test)]
mod wav_cache_tests {
    use super::WavCache;
    use std::io::Write;
    use std::path::PathBuf;

    /// Build a 16-bit mono PCM wav whose data chunk claims
    /// `claimed_data_bytes` but actually holds only `real_samples`.
    fn wav_with_claimed_data_len(claimed_data_bytes: u32, real_samples: &[i16]) -> Vec<u8> {
        let mut buf = Vec::new();
        buf.extend_from_slice(b"RIFF");
        buf.extend_from_slice(&(36 + claimed_data_bytes).to_le_bytes());
        buf.extend_from_slice(b"WAVE");
        buf.extend_from_slice(b"fmt ");
        buf.extend_from_slice(&16u32.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
        buf.extend_from_slice(&1u16.to_le_bytes()); // mono
        buf.extend_from_slice(&44100u32.to_le_bytes());
        buf.extend_from_slice(&(44100u32 * 2).to_le_bytes()); // byte rate
        buf.extend_from_slice(&2u16.to_le_bytes()); // block align
        buf.extend_from_slice(&16u16.to_le_bytes());
        buf.extend_from_slice(b"data");
        buf.extend_from_slice(&claimed_data_bytes.to_le_bytes());
        for s in real_samples {
            buf.extend_from_slice(&s.to_le_bytes());
        }
        buf
    }

    /// Unique temp workspace with a `wavs/` directory (test helper).
    fn temp_workspace(name: &str) -> PathBuf {
        let mut path = std::env::temp_dir();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        path.push(format!(
            "modular_wav_cache_{}_{}_{}",
            name,
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(path.join("wavs")).expect("create workspace");
        path
    }

    #[test]
    fn decode_is_bounded_by_actual_file_size() {
        // The data chunk claims ~80 MB (40M samples) but the file holds 4000
        // samples; the decode must be bounded by the file's byte size, not the
        // claimed chunk length.
        let workspace = temp_workspace("hostile_len");
        let bytes = wav_with_claimed_data_len(80_000_000, &[i16::MAX; 4000]);
        let wav_path = workspace.join("wavs").join("hostile.wav");
        std::fs::File::create(&wav_path)
            .and_then(|mut f| f.write_all(&bytes))
            .expect("write wav");
        let file_len = std::fs::metadata(&wav_path).expect("stat wav").len();

        let mut cache = WavCache::new(workspace.clone());
        let result = cache.load("/wavs/hostile.wav");
        let _ = std::fs::remove_dir_all(&workspace);

        result.expect("a wav with an overlong data chunk must decode");
        let frames = cache.entries["/wavs/hostile.wav"].data.frame_count() as u64;
        assert!(
            frames > 0 && frames <= file_len / 2,
            "decoded {} frames from a {}-byte file",
            frames,
            file_len
        );
    }

    /// Build a 16-bit stereo PCM wav whose data chunk claims
    /// `claimed_data_bytes` (a multiple of the 4-byte frame) but actually holds
    /// only `real_samples` interleaved samples.
    fn stereo_wav_with_claimed_data_len(claimed_data_bytes: u32, real_samples: &[i16]) -> Vec<u8> {
        let mut buf = Vec::new();
        buf.extend_from_slice(b"RIFF");
        buf.extend_from_slice(&(36 + claimed_data_bytes).to_le_bytes());
        buf.extend_from_slice(b"WAVE");
        buf.extend_from_slice(b"fmt ");
        buf.extend_from_slice(&16u32.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
        buf.extend_from_slice(&2u16.to_le_bytes()); // stereo
        buf.extend_from_slice(&44100u32.to_le_bytes());
        buf.extend_from_slice(&(44100u32 * 4).to_le_bytes()); // byte rate
        buf.extend_from_slice(&4u16.to_le_bytes()); // block align
        buf.extend_from_slice(&16u16.to_le_bytes());
        buf.extend_from_slice(b"data");
        buf.extend_from_slice(&claimed_data_bytes.to_le_bytes());
        for s in real_samples {
            buf.extend_from_slice(&s.to_le_bytes());
        }
        buf
    }

    #[test]
    fn truncated_stereo_decodes_whole_frames() {
        // A truncated stereo file ends on an odd interleaved-sample count; the
        // two channels must stay equal length so the mono mixdown stays in
        // bounds.
        let workspace = temp_workspace("truncated_stereo");
        let bytes = stereo_wav_with_claimed_data_len(80_000_000, &[i16::MAX; 3001]);
        std::fs::File::create(workspace.join("wavs").join("trunc.wav"))
            .and_then(|mut f| f.write_all(&bytes))
            .expect("write wav");

        let mut cache = WavCache::new(workspace.clone());
        let result = cache.load("/wavs/trunc.wav");
        let _ = std::fs::remove_dir_all(&workspace);

        result.expect("truncated stereo wav must decode without error");
        let data = &cache.entries["/wavs/trunc.wav"].data;
        assert_eq!(data.channel_count(), 2);
        // 3001 interleaved samples hold 1500 whole frames.
        assert_eq!(data.frame_count(), 1500);
    }

    #[test]
    fn a_chunk_of_odd_length_is_followed_by_its_pad_byte() {
        // RIFF pads an odd-length chunk to an even size, so the data chunk
        // after an odd `bext` starts one byte past the chunk's stated end.
        let mut body = Vec::new();
        body.extend_from_slice(b"WAVE");
        body.extend_from_slice(b"fmt ");
        body.extend_from_slice(&16u32.to_le_bytes());
        body.extend_from_slice(&1u16.to_le_bytes()); // PCM
        body.extend_from_slice(&1u16.to_le_bytes()); // mono
        body.extend_from_slice(&44100u32.to_le_bytes());
        body.extend_from_slice(&(44100u32 * 2).to_le_bytes()); // byte rate
        body.extend_from_slice(&2u16.to_le_bytes()); // block align
        body.extend_from_slice(&16u16.to_le_bytes());
        body.extend_from_slice(b"bext");
        body.extend_from_slice(&3u32.to_le_bytes());
        body.extend_from_slice(&[1, 2, 3, 0]); // three bytes + pad
        body.extend_from_slice(b"data");
        body.extend_from_slice(&8u32.to_le_bytes());
        for s in [i16::MAX, 0, i16::MIN, 0] {
            body.extend_from_slice(&s.to_le_bytes());
        }
        let mut bytes = b"RIFF".to_vec();
        bytes.extend_from_slice(&(body.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&body);

        let workspace = temp_workspace("odd_chunk");
        std::fs::File::create(workspace.join("wavs").join("odd.wav"))
            .and_then(|mut f| f.write_all(&bytes))
            .expect("write wav");
        let mut cache = WavCache::new(workspace.clone());
        let result = cache.load("/wavs/odd.wav");
        let _ = std::fs::remove_dir_all(&workspace);

        let info = result.expect("a wav with an odd-length chunk must decode");
        assert_eq!(info.frame_count, 4);
        let data = &cache.entries["/wavs/odd.wav"].data;
        assert_eq!(data.channel_count(), 1);
        assert_eq!(data.frame_count(), 4);
    }

    #[test]
    fn paths_resolve_from_the_workspace_root_and_follow_its_links() {
        let workspace = temp_workspace("paths");
        let outside = temp_workspace("paths_outside");
        std::fs::File::create(workspace.join("wavs").join("kick.wav")).expect("write wav");
        std::fs::File::create(outside.join("wavs").join("linked.wav")).expect("write wav");
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("wavs"), workspace.join("linked")).expect("link");
        let cache = WavCache::new(workspace.clone());

        let resolved = cache.asset_file("/wavs/kick.wav");
        #[cfg(unix)]
        let linked = cache.asset_file("/linked/linked.wav");
        let escapes: Vec<_> = [
            "wavs/kick.wav",
            "/",
            "//wavs/kick.wav",
            "/../kick.wav",
            "/wavs/../../kick.wav",
            "/./wavs/kick.wav",
        ]
        .into_iter()
        .filter(|bad| cache.asset_file(bad).is_ok())
        .collect();
        let _ = std::fs::remove_dir_all(&workspace);
        let _ = std::fs::remove_dir_all(&outside);

        assert!(
            resolved.expect("rooted path").ends_with("wavs/kick.wav"),
            "a plain rooted path resolves inside the workspace"
        );
        #[cfg(unix)]
        assert!(
            linked.expect("linked path").ends_with("wavs/linked.wav"),
            "a link out of the workspace is followed"
        );
        assert!(escapes.is_empty(), "accepted {escapes:?}");
    }

    #[test]
    fn builtin_paths_resolve_from_the_builtin_folder_and_stay_inside_it() {
        let builtin = temp_workspace("builtin");
        let outside = temp_workspace("builtin_outside");
        std::fs::File::create(builtin.join("wavs").join("table.wav")).expect("write wav");
        std::fs::File::create(outside.join("wavs").join("secret.wav")).expect("write wav");
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("wavs"), builtin.join("linked")).expect("link");
        let mut cache = WavCache::new(std::path::PathBuf::new());
        cache.set_builtin_path(builtin.clone());

        let resolved = cache.asset_file("builtin/wavs/table.wav");
        let escapes: Vec<_> = [
            "builtin/",
            "builtin//wavs/table.wav",
            "builtin/../wavs/table.wav",
            "builtin/./wavs/table.wav",
            "builtin/linked/secret.wav",
        ]
        .into_iter()
        .filter(|bad| cache.asset_file(bad).is_ok())
        .collect();
        let _ = std::fs::remove_dir_all(&builtin);
        let _ = std::fs::remove_dir_all(&outside);

        assert!(
            resolved
                .expect("builtin path without a workspace")
                .ends_with("wavs/table.wav"),
            "a builtin path resolves inside the builtin folder"
        );
        assert!(escapes.is_empty(), "accepted {escapes:?}");
    }

    #[test]
    fn bundled_wavetables_load_as_whole_frames_of_2048() {
        let assets = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/builtin");
        let tables = assets.join("tables/mi");
        let mut cache = WavCache::new(std::path::PathBuf::new());
        cache.set_builtin_path(assets);
        let mut names: Vec<_> = std::fs::read_dir(&tables)
            .expect("bundled tables")
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|name| name.ends_with(".wav"))
            .collect();
        names.sort();
        assert_eq!(names.len(), 25, "{names:?}");
        for name in names {
            let path = format!("builtin/tables/mi/{name}");
            let info = cache
                .load(&path)
                .unwrap_or_else(|e| panic!("{path}: {}", e.reason));
            assert_eq!(info.channels, 1, "{path}");
            assert!(
                [8 * 2048, 16 * 2048].contains(&info.frame_count),
                "{path}: {} samples",
                info.frame_count
            );
            assert_eq!(
                cache.entries[&path].data.detected_frame_size,
                Some(2048),
                "{path}"
            );
        }
    }

    #[test]
    fn bundled_impulse_responses_load() {
        let assets = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/builtin");
        let mut cache = WavCache::new(std::path::PathBuf::new());
        cache.set_builtin_path(assets.clone());
        let mut names: Vec<_> = std::fs::read_dir(assets.join("irs"))
            .expect("bundled impulse responses")
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|name| name.ends_with(".wav"))
            .collect();
        names.sort();
        assert!(!names.is_empty());
        for name in names {
            let path = format!("builtin/irs/{name}");
            let info = cache
                .load(&path)
                .unwrap_or_else(|e| panic!("{path}: {}", e.reason));
            assert!([1, 2].contains(&info.channels), "{path}");
            let seconds = info.frame_count as f64 / f64::from(info.sample_rate);
            assert!((0.5..=20.0).contains(&seconds), "{path}: {seconds} s");
            let peak = (0..info.channels as usize)
                .flat_map(|c| cache.entries[&path].data.channel(c).iter())
                .fold(0.0f32, |m, x| m.max(x.abs()));
            assert!((0.85..=0.9).contains(&peak), "{path}: peak {peak}");
        }
    }

    #[test]
    fn bundled_amen_break_carries_loop_metadata_and_cues() {
        let assets = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/builtin");
        let mut cache = WavCache::new(std::path::PathBuf::new());
        cache.set_builtin_path(assets);

        let info = cache
            .load("builtin/wavs/amen.wav")
            .unwrap_or_else(|e| panic!("amen.wav: {}", e.reason));
        assert_eq!(info.channels, 2);
        assert_eq!(info.sample_rate, 44_100);
        assert_eq!(info.frame_count, 307_037);
        assert_eq!(info.bit_depth, 16);
        assert_eq!(info.playback.as_deref(), Some("loop"));
        assert_eq!(info.beats, Some(16));
        assert_eq!(
            info.time_signature.as_ref().map(|ts| (ts.num, ts.den)),
            Some((4, 4))
        );
        let bpm = info.bpm.expect("amen.wav carries ACID BPM");
        let expected_bpm = 16.0 * 60.0 / info.duration;
        assert!(
            (bpm - expected_bpm).abs() < 1e-4,
            "bpm={bpm}, expected={expected_bpm}"
        );
        let bar_count = info.bar_count.expect("amen.wav derives bar_count");
        assert!((bar_count - 4.0).abs() < 1e-5, "bar_count={bar_count}");
        assert!(info.pitch.is_none(), "drums have no root pitch");
        assert!(info.loops.is_empty(), "no smpl loops");

        assert_eq!(info.cue_points.len(), 46);
        assert_eq!(info.cue_points[0].position, 0.0);
        assert_eq!(info.cue_points[0].label, "kick");
        for pair in info.cue_points.windows(2) {
            assert!(
                pair[1].position > pair[0].position,
                "cue points not ascending: {:?} -> {:?}",
                pair[0].position,
                pair[1].position
            );
        }
        assert!(info.cue_points.last().unwrap().position < info.duration);
        assert!(info.cue_points.iter().all(|c| !c.label.is_empty()));
        assert!(info.cue_points.iter().any(|c| c.label == "crash"));
    }

    #[test]
    fn without_a_workspace_no_path_resolves() {
        let cache = WavCache::new(std::path::PathBuf::new());
        let error = cache.asset_file("/kick.wav").expect_err("no workspace");
        assert!(
            error.reason.contains("open a workspace folder"),
            "{}",
            error.reason
        );
    }
}
