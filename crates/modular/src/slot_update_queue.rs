//! The audio thread's queue of per-slot updates, each waiting on its own
//! quantization trigger and swapped in place when it fires.

use crate::commands::{AudioError, GarbageItem, QueuedTrigger, SlotUpdate};
use modular_core::types::SameIds;

use super::AudioProcessor;

/// Maximum number of concurrently queued independent per-slot updates on the
/// audio thread. Pre-sized inline so enqueuing/dequeuing never allocates.
pub(super) const MAX_QUEUED_SLOT_UPDATES: usize = 32;

impl AudioProcessor {
    /// Enqueue a per-slot update in the fixed inline array (zero allocation).
    /// Supersedes any pending update for the same `slot_id`, shipping the
    /// displaced husk back to the main thread.
    pub(super) fn enqueue_slot_update(&mut self, update: Box<SlotUpdate>, trigger: QueuedTrigger) {
        for idx in 0..MAX_QUEUED_SLOT_UPDATES {
            if self.queued_slot_updates[idx]
                .as_ref()
                .is_some_and(|(u, _)| u.slot_id == update.slot_id)
            {
                if let Some((old, _)) = self.queued_slot_updates[idx].replace((update, trigger)) {
                    self.try_push_garbage_item(GarbageItem::SlotUpdate(old));
                }
                return;
            }
        }
        if let Some(empty) = self.queued_slot_updates.iter_mut().find(|s| s.is_none()) {
            *empty = Some((update, trigger));
            return;
        }
        // Every entry is taken: the waiting updates keep their places and this
        // one is dropped, reported through the error queue that also carries
        // it back for deallocation.
        if let Err(rtrb::PushError::Full(AudioError::SlotUpdateDropped { update })) =
            self.error_tx.push(AudioError::SlotUpdateDropped { update })
        {
            self.try_push_garbage_item(GarbageItem::SlotUpdate(update));
        }
    }

    pub(super) fn discard_queued_slot_updates(&mut self) {
        for idx in 0..MAX_QUEUED_SLOT_UPDATES {
            if let Some((old, _)) = self.queued_slot_updates[idx].take() {
                self.try_push_garbage_item(GarbageItem::SlotUpdate(old));
            }
        }
    }

    pub(super) fn has_queued_slot_updates(&self) -> bool {
        self.queued_slot_updates.iter().any(Option::is_some)
    }

    /// Scan already-filled `ROOT_CLOCK` outputs (or session bar) across
    /// `[from, limit)` to find the earliest sample index where any armed
    /// `queued_slot_updates` entry triggers. Pure read-only, zero alloc.
    pub(super) fn earliest_slot_trigger_sample(
        &self,
        from: usize,
        limit: usize,
        written_at_call: usize,
    ) -> Option<usize> {
        let mut earliest: Option<usize> = None;
        for entry in &self.queued_slot_updates {
            let Some((update, trigger)) = entry.as_ref() else {
                continue;
            };
            let hit =
                self.slot_update_trigger_in_range(update, trigger, from, limit, written_at_call);
            if let Some(pos) = hit {
                earliest = Some(earliest.map_or(pos, |cur| cur.min(pos)));
                if pos == from {
                    break;
                }
            }
        }
        earliest
    }

    pub(super) fn slot_update_trigger_in_range(
        &self,
        update: &SlotUpdate,
        trigger: &QueuedTrigger,
        from: usize,
        limit: usize,
        written_at_call: usize,
    ) -> Option<usize> {
        self.scan_for_swap(trigger, update.at_bar, from, limit, written_at_call, false)
    }

    /// Apply every armed `queued_slot_updates` entry whose trigger fires at
    /// `swap_pos`. Returns `true` if at least one slot swapped. Zero alloc.
    pub(super) fn apply_ready_slot_updates(
        &mut self,
        swap_pos: usize,
        written_at_call: usize,
    ) -> bool {
        let mut swapped_any = false;
        for idx in 0..MAX_QUEUED_SLOT_UPDATES {
            let ready = match self.queued_slot_updates[idx].as_ref() {
                Some((update, trigger)) => {
                    self.slot_update_trigger_in_range(
                        update,
                        trigger,
                        swap_pos,
                        swap_pos + 1,
                        written_at_call,
                    ) == Some(swap_pos)
                }
                None => false,
            };
            if ready
                && let Some((update, _)) = self.queued_slot_updates[idx].take()
                && self.apply_slot_update(update, swap_pos)
            {
                swapped_any = true;
            }
        }
        swapped_any
    }

    /// Swap a single isolated slot's modules in place with zero allocation,
    /// transferring state from each predecessor, reconnecting, rebuilding
    /// process-order pointers, and shipping displaced modules to garbage.
    pub(super) fn apply_slot_update(
        &mut self,
        mut update: Box<SlotUpdate>,
        swap_pos: usize,
    ) -> bool {
        if update.base_update_id != self.transport_meter.read_applied_update_id() {
            self.try_push_garbage_item(GarbageItem::SlotUpdate(update));
            return false;
        }
        let mut swapped_any = false;
        for (mod_id, new_mod, skip_transfer) in &mut update.modules {
            swapped_any |= self.swap_module_in_place(mod_id, new_mod, *skip_transfer, swap_pos);
        }
        if swapped_any {
            self.patch.connect_all();
            self.rebuild_process_order_ptrs();
        }
        self.try_push_garbage_item(GarbageItem::SlotUpdate(update));
        swapped_any
    }

    /// Put `replacement` in place of module `id`, carrying the old module's
    /// state into it unless `skip_transfer`, and leave the old module in
    /// `replacement` to ship back for deallocation. Re-inserts under the map's
    /// owned key, so the map neither allocates nor frees. Returns false,
    /// changing nothing, when no module has that id. The caller reconnects the
    /// patch and rebuilds process-order pointers after its last swap.
    pub(super) fn swap_module_in_place(
        &mut self,
        id: &str,
        replacement: &mut Box<dyn modular_core::types::Sampleable>,
        skip_transfer: bool,
        swap_pos: usize,
    ) -> bool {
        let Some((key, mut old)) = self.patch.sampleables.remove_entry(id) else {
            return false;
        };
        if !skip_transfer {
            replacement.transfer_state_from(old.as_ref(), &SameIds);
        }
        if swap_pos > 0 {
            replacement.set_initial_index(swap_pos);
        }
        std::mem::swap(replacement, &mut old);
        self.patch.sampleables.insert(key, old);
        true
    }
}
