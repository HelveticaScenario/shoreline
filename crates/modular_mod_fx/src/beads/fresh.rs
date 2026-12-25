//! Recording buffers handed to the recording voices of `$granular` and
//! `$clockedDelay` across patch updates.

use super::buffer::GrainBuffer;
use super::chain::Media;

/// Silent recording buffers made on the main thread, one per voice. A voice
/// takes one in `on_patch_update` when it has no recording at the module's
/// quality, and leaves the buffer it gives up here, to drop with the params on
/// the main thread. A clone starts empty, as `init` fills it.
#[derive(Default)]
pub(super) struct FreshBuffers(Vec<GrainBuffer>);

impl FreshBuffers {
    /// A buffer as long as `media` records for each of `voices`. Main thread
    /// only.
    pub(super) fn allocate(voices: usize, media: Media) -> Self {
        Self((0..voices).map(|_| recording(media)).collect())
    }

    /// As [`Self::allocate`], but a voice `idle` picks gets a share of
    /// `silence` instead, which it takes in exchange for any recording it
    /// holds. Main thread only.
    pub(super) fn allocate_sounding(
        voices: usize,
        media: Media,
        idle: impl Fn(usize) -> bool,
        silence: &GrainBuffer,
    ) -> Self {
        Self(
            (0..voices)
                .map(|v| {
                    if idle(v) {
                        silence.clone()
                    } else {
                        recording(media)
                    }
                })
                .collect(),
        )
    }

    /// Give voice `voice` a fresh buffer in place of `buffer` when `buffer`
    /// has no recording, or when `cleared` because the quality changed.
    /// Returns whether it did; the fresh buffer needs no clearing.
    /// Allocation-free.
    pub(super) fn hand_out(
        &mut self,
        voice: usize,
        buffer: &mut GrainBuffer,
        cleared: bool,
    ) -> bool {
        match self.0.get_mut(voice) {
            Some(fresh) if (cleared || !buffer.records()) && fresh.records() => {
                std::mem::swap(buffer, fresh);
                true
            }
            _ => false,
        }
    }

    /// Take back the recording of idle voice `voice` in exchange for its share
    /// of silence, to drop with the params on the main thread.
    /// Allocation-free.
    pub(super) fn release(&mut self, voice: usize, buffer: &mut GrainBuffer) {
        if let Some(silence) = self.0.get_mut(voice)
            && buffer.records()
            && !silence.records()
        {
            std::mem::swap(buffer, silence);
        }
    }
}

/// An empty buffer as long as `media` records. Main thread only.
fn recording(media: Media) -> GrainBuffer {
    let mut buffer = GrainBuffer::default();
    buffer.allocate_frames(media.max_delay());
    buffer
}

impl Clone for FreshBuffers {
    fn clone(&self) -> Self {
        Self::default()
    }
}

impl modular_runtime::types::Connect for FreshBuffers {
    fn apply_default_connections(&mut self) {}
    fn connect(&mut self, _patch: &modular_runtime::patch::Patch) {}
    fn collect_cables(&self, _sink: &mut Vec<modular_runtime::types::CableSource>) {}
    fn collect_lane_cables(&self, _sink: &mut Vec<modular_runtime::types::CableSource>) {}
    fn inject_index_ptr(&mut self, _ptr: *const std::cell::Cell<usize>) {}
    fn expand_lanes(&mut self, _expansion: &modular_runtime::types::LaneExpansion) {}
    fn mark_glides(
        &mut self,
        _old: Option<&Self>,
        _generation: u64,
        _ids: &dyn modular_runtime::types::PreviousIds,
    ) {
    }
}
