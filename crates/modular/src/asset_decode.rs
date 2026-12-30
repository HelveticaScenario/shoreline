//! Decoding audio files and tracing drawings into the asset caches. Each
//! load decodes with the cache locks released, so a worker thread can run it
//! while the main thread keeps using the caches.

use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

use napi::Result;
use parking_lot::Mutex;

use crate::audio_container::Container;
use crate::{
    BUILTIN_PREFIX, WavCache, WavCacheEntry, WavLoadInfo, build_wav_load_info,
    detect_wavetable_frame_size, drawing_cache, media_audio, mtime_to_epoch_millis, wav_metadata,
};

/// Whether the file at `full_path` is still the version modified at `mtime`.
/// A decode of a version the file no longer holds is never cached, so a slow
/// decode cannot replace the newer version a later load cached meanwhile.
fn still_current(full_path: &Path, mtime: SystemTime) -> bool {
    std::fs::metadata(full_path)
        .and_then(|metadata| metadata.modified())
        .is_ok_and(|current| current == mtime)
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

/// Longest compressed sample decoded into memory, in seconds. A WAV's or
/// AIFF's length is bounded by its file size, but a small compressed file can hold hours.
const MAX_COMPRESSED_SAMPLE_SECONDS: u64 = 2 * 60 * 60;

/// Decode an audio file and its metadata without holding any cache lock (safe
/// on a worker thread). The file's content, not its extension, decides how it
/// is read; only a RIFF file carries pitch, loops and cue points.
fn decode_wav_file(
    path: &str,
    full_path: &Path,
    mtime: SystemTime,
) -> Result<(WavCacheEntry, WavLoadInfo)> {
    let read_error = |e: std::io::Error| {
        napi::Error::from_reason(format!("Failed to read {}: {e}", full_path.display()))
    };
    let mut file = std::fs::File::open(full_path).map_err(read_error)?;
    let container = Container::of(&mut file).map_err(read_error)?;
    let max_seconds = match container {
        Container::Riff | Container::Aiff => None,
        Container::Ogg | Container::Other => Some(MAX_COMPRESSED_SAMPLE_SECONDS),
    };
    let decoded = media_audio::decode_audio(full_path, max_seconds)
        .map_err(|e| napi::Error::from_reason(format!("Failed to read audio file: {e}")))?
        .ok_or_else(|| napi::Error::from_reason(format!("no audio in {}", full_path.display())))?;
    let file_sample_rate = decoded.sample_rate as f32;
    let bit_depth = decoded.bit_depth.unwrap_or(32) as u16;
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

    let metadata = if container == Container::Riff {
        wav_metadata::extract(
            &mut file,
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
        })?
    } else {
        wav_metadata::from_audio(
            decoded.sample_rate,
            frame_count as u64,
            bit_depth,
            full_path,
            &mono_for_analysis,
        )
    };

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

/// Load the audio file at `path` into `cache` unless it holds it unchanged,
/// decoding with the lock released. `path` is a workspace or built-in path
/// (see `asset_file`), and is also the cache key a `Wav` parameter uses to
/// find the decoded audio. A workspace file decoded across a workspace change
/// is returned without being cached.
pub(crate) fn load_wav_into(cache: &Mutex<WavCache>, path: &str) -> Result<WavLoadInfo> {
    let (full_path, mtime, expected_workspace) = {
        let cache = cache.lock();
        let full_path = cache.asset_file(path)?;
        let metadata = std::fs::metadata(&full_path)
            .map_err(|e| napi::Error::from_reason(format!("cannot read {path} ({e})")))?;
        let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if let Some(info) = cache.cached_info(path, mtime) {
            return Ok(info);
        }
        (full_path, mtime, cache.workspace_path.clone())
    };
    let (entry, info) = decode_wav_file(path, &full_path, mtime)?;
    let mut cache = cache.lock();
    if (path.starts_with(BUILTIN_PREFIX) || cache.workspace_path == expected_workspace)
        && still_current(&full_path, mtime)
    {
        cache.entries.insert(path.to_string(), entry);
    }
    Ok(info)
}

/// Decode the audio track of the workspace media file at `rel_path` into
/// `cache` unless it holds it unchanged, decoding with the lock released.
/// `None` means the file has no audio track. The entry is keyed
/// `media:<path>`, which is also the path of the returned info, so a `Wav`
/// built from it resolves to this entry. Audio decoded across a workspace
/// change is returned without being cached.
pub(crate) fn load_media_audio_into(
    cache: &Mutex<WavCache>,
    rel_path: &str,
) -> Result<Option<WavLoadInfo>> {
    let (key, full_path, mtime, expected_workspace) = {
        let cache = cache.lock();
        let (key, full_path, mtime, workspace) = cache.resolve_media_audio(rel_path)?;
        if let Some(info) = cache.cached_info(&key, mtime) {
            return Ok(Some(info));
        }
        (key, full_path, mtime, workspace)
    };
    let decoded = decode_media_audio_file(&key, &full_path, mtime)?;
    let mut cache = cache.lock();
    if cache.workspace_path != expected_workspace {
        return Ok(decoded.map(|(_, info)| info));
    }
    match decoded {
        Some((entry, info)) => {
            if still_current(&full_path, mtime) {
                cache.entries.insert(key, entry);
            }
            Ok(Some(info))
        }
        None => {
            if still_current(&full_path, mtime) {
                cache.entries.remove(&key);
            }
            Ok(None)
        }
    }
}

/// Trace the SVG drawing at `path` into `drawing_cache` unless it holds it
/// unchanged (and with morph tables built when `need_morphs` is set), tracing
/// with both locks released. A workspace drawing traced across a workspace
/// change is returned without being cached: the check and the insert hold
/// `wav_cache`'s lock, which `set_wav_workspace` holds while it forgets the
/// workspace's drawings.
pub(crate) fn load_drawing_into(
    wav_cache: &Mutex<WavCache>,
    drawing_cache: &Mutex<drawing_cache::DrawingCache>,
    path: &str,
    need_morphs: bool,
) -> Result<drawing_cache::DrawingLoadInfo> {
    let (file, expected_workspace) = {
        let cache = wav_cache.lock();
        (cache.asset_file(path)?, cache.workspace_path.clone())
    };
    if let Some(cached) = drawing_cache
        .lock()
        .check_cached(path, &file, need_morphs)?
    {
        return Ok(cached);
    }
    let (entry, info) = drawing_cache::decode_drawing_file(path, &file, need_morphs)?;
    let wav_cache = wav_cache.lock();
    if path.starts_with(BUILTIN_PREFIX) || wav_cache.workspace_path == expected_workspace {
        drawing_cache.lock().insert(path.to_string(), entry);
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn only_the_version_a_file_still_holds_is_current() {
        let path = std::env::temp_dir().join(format!(
            "shoreline_still_current_{}.wav",
            std::process::id()
        ));
        std::fs::write(&path, b"RIFF").expect("write file");
        let mtime = std::fs::metadata(&path)
            .and_then(|m| m.modified())
            .expect("stat file");

        let current = still_current(&path, mtime);
        let earlier = still_current(&path, mtime - Duration::from_secs(5));
        let later = still_current(&path, mtime + Duration::from_secs(5));
        let _ = std::fs::remove_file(&path);
        let removed = still_current(&path, mtime);

        assert!(current);
        assert!(!earlier, "a decode of an older version is stale");
        assert!(!later, "a decode of a version since replaced is stale");
        assert!(!removed, "a decode of a deleted file is stale");
    }
}
