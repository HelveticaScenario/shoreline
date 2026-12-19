//! What the audio thread reports on each slot update leaving its queue, and
//! the ring that carries the reports to the main thread.

use parking_lot::Mutex;
use rtrb::RingBuffer;

/// How a slot update left the audio thread's queue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SlotOutcomeKind {
    /// Swapped into the playing patch.
    Fired,
    /// Replaced in the queue by a later run's update to the same slot.
    Superseded,
    /// Its trigger came after the patch it was settled for stopped playing.
    Stale,
    /// Thrown away by a stop, a cancel or a whole patch update.
    Discarded,
    /// Never queued: every queue entry was taken.
    Dropped,
}

/// The audio thread's report on one slot update. Plain data, so pushing it
/// never allocates.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SlotOutcome {
    pub(crate) update_id: u64,
    pub(crate) slot_index: u32,
    pub(crate) kind: SlotOutcomeKind,
}

/// Outcomes the ring holds between main-thread drains: four times the slot
/// updates the queue holds at once.
const SLOT_OUTCOME_CAPACITY: usize = 128;

pub(crate) type SlotOutcomeProducer = rtrb::Producer<SlotOutcome>;

/// The ring the audio thread reports slot outcomes on: the main thread's end,
/// and the audio thread's until the engine takes it.
pub(crate) struct SlotOutcomeRing {
    rx: Mutex<rtrb::Consumer<SlotOutcome>>,
    tx: Mutex<Option<SlotOutcomeProducer>>,
}

impl Default for SlotOutcomeRing {
    fn default() -> Self {
        let (tx, rx) = RingBuffer::new(SLOT_OUTCOME_CAPACITY);
        Self {
            rx: Mutex::new(rx),
            tx: Mutex::new(Some(tx)),
        }
    }
}

impl SlotOutcomeRing {
    /// The audio thread's end. Taken once, by the one engine the state drives.
    pub(crate) fn take_producer(&self) -> SlotOutcomeProducer {
        self.tx
            .lock()
            .take()
            .expect("an AudioState drives one engine")
    }

    /// Every outcome reported since the last drain, oldest first.
    pub(crate) fn drain(&self) -> Vec<SlotOutcome> {
        let mut rx = self.rx.lock();
        std::iter::from_fn(|| rx.pop().ok()).collect()
    }
}
