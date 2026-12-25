//! Main-thread copies of scope rings, so display snapshots read their windows
//! without holding the scope lock the audio thread pushes under.

use super::buffer::ring_slices;
use super::{SCOPE_RING_CAPACITY, SCOPE_RING_MASK, ScopeBuffer};
use std::collections::HashMap;

/// One copy per live ring, keyed by [`ScopeBuffer::ring_id`]. Main thread only.
#[derive(Default)]
pub(crate) struct ScopeMirrors {
    rings: HashMap<u64, RingMirror>,
}

struct RingMirror {
    /// Same layout as the ring: sequence `s` lives at `s & SCOPE_RING_MASK`.
    samples: Box<[f32]>,
    /// Sequences below this are copied.
    synced_to: u64,
    /// Synced since the last [`ScopeMirrors::prune`].
    seen: bool,
}

impl ScopeMirrors {
    /// Copy into `buffer`'s mirror every sample written since its last sync
    /// (the whole live ring the first time), leaving it identical to the ring
    /// for every sequence in the ring. Called under the scope lock, so the
    /// copy is bounded by what the audio thread wrote since the last poll.
    pub(crate) fn sync(&mut self, buffer: &ScopeBuffer) {
        let mirror = self
            .rings
            .entry(buffer.ring_id)
            .or_insert_with(|| RingMirror {
                samples: vec![0.0; SCOPE_RING_CAPACITY].into_boxed_slice(),
                synced_to: 0,
                seen: false,
            });
        let written = buffer.total_written;
        let oldest = written.saturating_sub(SCOPE_RING_CAPACITY as u64);
        let from = mirror.synced_to.clamp(oldest, written);
        let (a, b) = ring_slices(&buffer.ring, from, (written - from) as usize);
        let start = (from as usize) & SCOPE_RING_MASK;
        mirror.samples[start..start + a.len()].copy_from_slice(a);
        mirror.samples[..b.len()].copy_from_slice(b);
        mirror.synced_to = written;
        mirror.seen = true;
    }

    /// The synced copy of ring `ring_id`.
    pub(crate) fn ring(&self, ring_id: u64) -> Option<&[f32]> {
        self.rings.get(&ring_id).map(|m| &m.samples[..])
    }

    /// Drop the copies of rings not synced since the last prune.
    pub(crate) fn prune(&mut self) {
        self.rings.retain(|_, m| std::mem::take(&mut m.seen));
    }
}
