//! The audio thread's queue of per-slot updates, each waiting on its own
//! quantization trigger and swapped in place when it fires. Every slot update
//! that reaches the queue leaves it with exactly one [`SlotOutcome`].

use crate::commands::{AudioError, GarbageItem, QueuedTrigger, SlotUpdate};
use modular_core::types::{SameIds, Sampleable};

use super::AudioProcessor;
use super::slot_outcomes::{SlotOutcome, SlotOutcomeKind};

/// Maximum number of concurrently queued independent per-slot updates on the
/// audio thread. Pre-sized inline so enqueuing/dequeuing never allocates.
pub(super) const MAX_QUEUED_SLOT_UPDATES: usize = 32;

/// The last runs, by update id, whose slot updates fired over the playing
/// patch. Inline, so remembering one never allocates.
#[derive(Default)]
pub(super) struct FiredSlotRuns {
    /// 0 for an empty place.
    ids: [u64; MAX_QUEUED_SLOT_UPDATES],
    /// Where the next run goes.
    next: usize,
}

impl FiredSlotRuns {
    fn contains(&self, update_id: u64) -> bool {
        update_id != 0 && self.ids.contains(&update_id)
    }

    fn remember(&mut self, update_id: u64) {
        if !self.contains(update_id) {
            let next = self.next % MAX_QUEUED_SLOT_UPDATES;
            self.ids[next] = update_id;
            self.next = next + 1;
        }
    }
}

impl AudioProcessor {
    /// Report what became of `update` to the main thread. An outcome that
    /// finds the ring full is lost; the main thread then settles the run once
    /// a newer whole patch applies.
    fn report_slot_outcome(&mut self, update: &SlotUpdate, kind: SlotOutcomeKind) {
        let _ = self.slot_outcomes.push(SlotOutcome {
            update_id: update.update_id,
            slot_index: update.slot_index,
            kind,
        });
    }

    /// Enqueue a per-slot update in the fixed inline array (zero allocation).
    /// Supersedes any pending update for the same slot, shipping the
    /// displaced husk back to the main thread.
    pub(super) fn enqueue_slot_update(
        &mut self,
        mut update: Box<SlotUpdate>,
        mut trigger: QueuedTrigger,
    ) {
        self.settle_passed_bar(&mut trigger, &mut update.at_bar);
        for idx in 0..MAX_QUEUED_SLOT_UPDATES {
            if self.queued_slot_updates[idx]
                .as_ref()
                .is_some_and(|(u, _)| u.slot_index == update.slot_index)
            {
                if let Some((old, _)) = self.queued_slot_updates[idx].replace((update, trigger)) {
                    self.report_slot_outcome(&old, SlotOutcomeKind::Superseded);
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
        self.report_slot_outcome(&update, SlotOutcomeKind::Dropped);
        if let Err(rtrb::PushError::Full(AudioError::SlotUpdateDropped { update })) =
            self.error_tx.push(AudioError::SlotUpdateDropped { update })
        {
            self.try_push_garbage_item(GarbageItem::SlotUpdate(update));
        }
    }

    pub(super) fn discard_queued_slot_updates(&mut self) {
        for idx in 0..MAX_QUEUED_SLOT_UPDATES {
            if let Some((old, _)) = self.queued_slot_updates[idx].take() {
                self.report_slot_outcome(&old, SlotOutcomeKind::Discarded);
                self.try_push_garbage_item(GarbageItem::SlotUpdate(old));
            }
        }
    }

    pub(super) fn has_queued_slot_updates(&self) -> bool {
        self.queued_slot_updates.iter().any(Option::is_some)
    }

    /// Put `module` in place of module `module_id` in the queued slot update
    /// of run `update_id`, leaving the replaced module in `module`. False,
    /// changing nothing, when no queued slot update of that run holds it.
    pub(super) fn edit_queued_slot_module(
        &mut self,
        update_id: u64,
        module_id: &str,
        module: &mut Box<dyn Sampleable>,
    ) -> bool {
        let held = self
            .queued_slot_updates
            .iter_mut()
            .flatten()
            .filter(|(update, _)| update.update_id == update_id)
            .find_map(|(update, _)| update.modules.iter_mut().find(|(id, ..)| id == module_id));
        match held {
            Some((_, queued, _)) => {
                std::mem::swap(queued, module);
                true
            }
            None => false,
        }
    }

    /// Whether a slot update of run `update_id` fired over the playing patch.
    pub(super) fn slot_run_fired(&self, update_id: u64) -> bool {
        self.fired_slot_runs.contains(update_id)
    }

    /// Forget the runs fired over a patch that is being replaced.
    pub(super) fn forget_fired_slot_runs(&mut self) {
        self.fired_slot_runs = FiredSlotRuns::default();
    }

    fn remember_fired_slot_run(&mut self, update_id: u64) {
        self.fired_slot_runs.remember(update_id);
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

    /// Whether a swap waiting on `trigger` and `at_bar` finds its slot
    /// without reading ROOT_CLOCK: it applies at once or waits for a session
    /// bar (a solo `at_bar` reads ROOT_CLOCK's bar position).
    pub(super) fn fires_without_clock(&self, trigger: &QueuedTrigger, at_bar: Option<f64>) -> bool {
        matches!(trigger, QueuedTrigger::Immediate)
            || (at_bar.is_some() && self.external_clock.is_session_active())
    }

    /// Apply every armed `queued_slot_updates` entry whose trigger fires at
    /// `swap_pos`. With `clock_filled` false ROOT_CLOCK has not been stepped
    /// through `swap_pos`, so only entries that find their slot without it
    /// are considered. Returns `true` if at least one slot swapped. Zero
    /// alloc.
    pub(super) fn apply_ready_slot_updates(
        &mut self,
        swap_pos: usize,
        written_at_call: usize,
        clock_filled: bool,
    ) -> bool {
        let mut swapped_any = false;
        for idx in 0..MAX_QUEUED_SLOT_UPDATES {
            let ready = match self.queued_slot_updates[idx].as_ref() {
                Some((update, trigger)) => {
                    (clock_filled || self.fires_without_clock(trigger, update.at_bar))
                        && self.slot_update_trigger_in_range(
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

    /// Swap one slot's modules in place with zero allocation, transferring
    /// state from each predecessor, reconnecting, rebuilding process-order
    /// pointers, and shipping displaced modules to garbage. A slot update
    /// settled for a patch that is no longer playing is stale and changes
    /// nothing.
    pub(super) fn apply_slot_update(
        &mut self,
        mut update: Box<SlotUpdate>,
        swap_pos: usize,
    ) -> bool {
        if update.base_update_id != self.transport_meter.read_applied_update_id() {
            self.report_slot_outcome(&update, SlotOutcomeKind::Stale);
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
        self.report_slot_outcome(&update, SlotOutcomeKind::Fired);
        self.remember_fired_slot_run(update.update_id);
        self.transport_meter
            .write_landed_update_id(update.update_id);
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
        replacement: &mut Box<dyn Sampleable>,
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
