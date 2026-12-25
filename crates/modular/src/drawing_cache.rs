//! Drawings traced from SVG files, kept by path so a patch names a drawing
//! and the engine traces each file once per change.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

use modular_core::drawing::DrawingTable;
use napi::Result;
use napi_derive::napi;

use crate::{BUILTIN_PREFIX, mtime_to_epoch_millis};

/// The largest SVG file a drawing is traced from. Its text and parsed tree
/// are held only while it is traced; the cache keeps the traced table.
const MAX_DRAWING_BYTES: u64 = 64 * 1024 * 1024;

/// A traced drawing's reference for the patch.
#[napi(object)]
pub struct DrawingLoadInfo {
    pub path: String,
    /// File modification time, epoch milliseconds.
    pub mtime: f64,
    /// Width divided by height of the drawing's fitted bounds (`viewBox`, or
    /// stroke bounds when no `viewBox` is declared).
    pub aspect: f64,
}

pub(crate) struct Entry {
    table: Arc<DrawingTable>,
    mtime: SystemTime,
    len: u64,
}

#[derive(Default)]
pub(crate) struct DrawingCache {
    entries: HashMap<String, Entry>,
}

/// Read and trace an SVG file without holding any cache lock (safe to call on
/// a background worker thread).
pub(crate) fn decode_drawing_file(
    path: &str,
    file: &Path,
    need_morphs: bool,
) -> Result<(Entry, DrawingLoadInfo)> {
    let read_error =
        |e: &dyn std::fmt::Display| napi::Error::from_reason(format!("cannot read {path} ({e})"));
    let too_large = || {
        napi::Error::from_reason(format!(
            "{path}: drawings are limited to {} MB",
            MAX_DRAWING_BYTES / 1024 / 1024
        ))
    };
    let opened = std::fs::File::open(file).map_err(|e| read_error(&e))?;
    let metadata = opened.metadata().map_err(|e| read_error(&e))?;
    let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let len = metadata.len();
    if len > MAX_DRAWING_BYTES {
        return Err(too_large());
    }
    let mut bytes = Vec::with_capacity(len as usize);
    opened
        .take(MAX_DRAWING_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| read_error(&e))?;
    let actual_len = bytes.len() as u64;
    if actual_len > MAX_DRAWING_BYTES {
        return Err(too_large());
    }
    let svg = String::from_utf8(bytes).map_err(|e| read_error(&e))?;
    let table = DrawingTable::from_svg_with_morphs(&svg, need_morphs)
        .map_err(|e| napi::Error::from_reason(format!("{path}: {e}")))?;
    let loaded = DrawingLoadInfo {
        path: path.to_string(),
        mtime: mtime_to_epoch_millis(mtime),
        aspect: f64::from(table.aspect()),
    };
    Ok((
        Entry {
            table: Arc::new(table),
            mtime,
            len: actual_len,
        },
        loaded,
    ))
}

impl DrawingCache {
    /// Returns cached metadata when `file` matches the cached mtime, byte
    /// length, and morph requirement.
    pub(crate) fn check_cached(
        &self,
        path: &str,
        file: &Path,
        need_morphs: bool,
    ) -> Result<Option<DrawingLoadInfo>> {
        let metadata = std::fs::metadata(file)
            .map_err(|e| napi::Error::from_reason(format!("cannot read {path} ({e})")))?;
        let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let len = metadata.len();
        if let Some(entry) = self.entries.get(path)
            && entry.mtime == mtime
            && entry.len == len
            && (!need_morphs || entry.table.has_morphs())
        {
            return Ok(Some(DrawingLoadInfo {
                path: path.to_string(),
                mtime: mtime_to_epoch_millis(mtime),
                aspect: f64::from(entry.table.aspect()),
            }));
        }
        Ok(None)
    }

    pub(crate) fn insert(&mut self, path: String, entry: Entry) {
        self.entries.insert(path, entry);
    }

    /// Forgets the workspace's drawings, keeping the bundled ones.
    pub(crate) fn forget_workspace(&mut self) {
        self.entries
            .retain(|key, _| key.starts_with(BUILTIN_PREFIX));
    }

    /// Every traced drawing by path, as cheap clones for a patch update.
    pub(crate) fn snapshot(&self) -> HashMap<String, Arc<DrawingTable>> {
        self.entries
            .iter()
            .map(|(path, entry)| (path.clone(), Arc::clone(&entry.table)))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// An empty folder of its own for one test, removed when dropped.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos());
            let dir = std::env::temp_dir().join(format!(
                "modular_drawing_cache_{name}_{}_{nanos}",
                std::process::id()
            ));
            std::fs::create_dir_all(&dir).expect("create scratch folder");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    /// Load the drawing `path` names, `file` in the scratch folder taken as
    /// the workspace, into `cache` as the app does.
    fn load(
        cache: &mut DrawingCache,
        path: &str,
        file: &Path,
        need_morphs: bool,
    ) -> Result<DrawingLoadInfo> {
        let workspace = parking_lot::Mutex::new(crate::WavCache::new(
            file.parent().expect("file in a folder").to_path_buf(),
        ));
        let shared = parking_lot::Mutex::new(std::mem::take(cache));
        let result = crate::asset_decode::load_drawing_into(&workspace, &shared, path, need_morphs);
        *cache = shared.into_inner();
        result
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn frames_svg(frames: usize, padding: usize) -> String {
        let mut svg = String::from(
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-fps="12">"#,
        );
        for i in 0..frames {
            let x = i % 100;
            svg.push_str(&format!(
                r#"<g><path d="M{x} 0 V100" stroke="black"/><!--{}--></g>"#,
                " ".repeat(padding)
            ));
        }
        svg.push_str("</svg>");
        svg
    }

    #[test]
    fn a_drawing_over_four_megabytes_loads() {
        let dir = Scratch::new("large");
        let file = dir.path().join("clip.svg");
        let svg = frames_svg(600, 8 * 1024);
        assert!(svg.len() > 4 * 1024 * 1024, "{}", svg.len());
        std::fs::write(&file, &svg).unwrap();

        let mut cache = DrawingCache::default();
        let info = load(&mut cache, "/clip.svg", &file, false).unwrap();
        assert_eq!(info.path, "/clip.svg");
        assert!((info.aspect - 1.0).abs() < 1e-6);
        let snapshot = cache.snapshot();
        let mut drawing = modular_core::drawing::Drawing::new(info.path, Some(info.mtime));
        let mut patch = modular_core::patch::Patch::new();
        patch.drawing_data = snapshot;
        modular_core::types::Connect::connect(&mut drawing, &patch);
        // Frame 0 is the line at x = 0 (-5.0 V) and frame 99 at x = 99 (+4.9 V) in viewBox 0..100.
        assert!(drawing.trace(0.25, 0)[0] < -4.9);
        assert!(drawing.trace(0.25, 99)[0] > 4.85);
        assert_eq!(drawing.frame_pos(1.0), 12.0);
    }

    #[test]
    fn an_unchanged_file_keeps_its_table_and_a_rewritten_one_is_traced_again() {
        let dir = Scratch::new("change");
        let file = dir.path().join("d.svg");
        std::fs::write(&file, frames_svg(1, 0)).unwrap();
        let mut cache = DrawingCache::default();
        load(&mut cache, "/d.svg", &file, false).unwrap();
        let first = Arc::clone(&cache.snapshot()["/d.svg"]);
        load(&mut cache, "/d.svg", &file, false).unwrap();
        assert!(Arc::ptr_eq(&first, &cache.snapshot()["/d.svg"]));

        std::fs::write(&file, frames_svg(2, 0)).unwrap();
        load(&mut cache, "/d.svg", &file, false).unwrap();
        assert!(!Arc::ptr_eq(&first, &cache.snapshot()["/d.svg"]));
    }

    #[test]
    fn unblended_entry_upgrades_when_blend_is_requested_and_stays_cached() {
        let dir = Scratch::new("blend_upgrade");
        let file = dir.path().join("anim.svg");
        std::fs::write(&file, frames_svg(3, 0)).unwrap();
        let mut cache = DrawingCache::default();

        load(&mut cache, "/anim.svg", &file, false).unwrap();
        let unblended = Arc::clone(&cache.snapshot()["/anim.svg"]);
        assert!(!unblended.has_morphs());

        // Subsequent unblended loads reuse the cached frames-only table.
        load(&mut cache, "/anim.svg", &file, false).unwrap();
        assert!(Arc::ptr_eq(&unblended, &cache.snapshot()["/anim.svg"]));

        // Requesting blend upgrades the cached table to include morph pairs.
        load(&mut cache, "/anim.svg", &file, true).unwrap();
        let blended = Arc::clone(&cache.snapshot()["/anim.svg"]);
        assert!(blended.has_morphs());
        assert!(!Arc::ptr_eq(&unblended, &blended));

        // Later unblended or blended loads both reuse the upgraded table.
        load(&mut cache, "/anim.svg", &file, false).unwrap();
        assert!(Arc::ptr_eq(&blended, &cache.snapshot()["/anim.svg"]));
        load(&mut cache, "/anim.svg", &file, true).unwrap();
        assert!(Arc::ptr_eq(&blended, &cache.snapshot()["/anim.svg"]));
    }

    #[test]
    fn a_file_past_the_limit_is_refused_before_it_is_read() {
        let dir = Scratch::new("limit");
        let file = dir.path().join("huge.svg");
        std::fs::File::create(&file)
            .unwrap()
            .set_len(MAX_DRAWING_BYTES + 1)
            .unwrap();
        let mut cache = DrawingCache::default();
        let err = load(&mut cache, "/huge.svg", &file, false).err().unwrap();
        assert!(err.reason.contains("limited to 64 MB"), "{}", err.reason);
    }
}
