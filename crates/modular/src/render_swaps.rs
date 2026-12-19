//! Where the audio callback cuts its render so a queued patch update and
//! queued slot updates each swap in on their exact sample, and the swaps
//! themselves.

use modular_core::types::ROOT_CLOCK_ID;

use super::AudioProcessor;

/// The swaps due in a range of the block, from [`AudioProcessor::find_swaps`].
pub(super) struct DueSwaps {
    /// The block sample the queued patch update swaps in on.
    pub(super) patch: Option<usize>,
    /// The first block sample any queued slot update swaps in on, before
    /// `patch`.
    slots: Option<usize>,
    /// Where the render stops: the first swap, or the end of the range.
    pub(super) end: usize,
}

impl AudioProcessor {
    /// The swaps due in `[block_pos, scan_end)`. The quantized scan for the
    /// queued patch update fills ROOT_CLOCK as it goes and stops at its
    /// trigger sample; an armed Immediate update leaves the clock untouched
    /// (the post-swap refill fills it under the new patch). Without a queued
    /// patch update the clock is already filled. Either way it is filled up
    /// to the patch update's sample, so slot updates due before it fire on
    /// their own samples.
    pub(super) fn find_swaps(&self, scan_end: usize, written_at_call: usize) -> DueSwaps {
        let patch = self.queued_update.as_ref().and_then(|(update, trigger)| {
            self.scan_for_swap(
                trigger,
                update.at_bar,
                self.block_pos,
                scan_end,
                written_at_call,
                true,
            )
        });
        let patch_end = patch.map_or(scan_end, |slot| slot.min(scan_end));
        let slots = self.earliest_slot_trigger_sample(self.block_pos, patch_end, written_at_call);
        DueSwaps {
            patch,
            slots,
            end: slots.map_or(patch_end, |slot| slot.min(patch_end)),
        }
    }

    /// Apply the swaps `due` finds at `block_pos`, once the render reached
    /// it, then fill ROOT_CLOCK to `eager_end` under a new patch. Returns
    /// whether anything swapped, which may step the output.
    pub(super) fn apply_due_swaps(
        &mut self,
        due: &DueSwaps,
        written_at_call: usize,
        eager_end: usize,
    ) -> bool {
        let swap_pos = self.block_pos;
        if swap_pos >= self.block_size {
            return false;
        }
        if due.patch == Some(swap_pos)
            && let Some((update, trigger)) = self.queued_update.take()
        {
            let applied_id = update.update_id;
            // Slot updates due on the same sample land first, so their runs
            // fire rather than being discarded by the patch that carries
            // them. A swap found without reading ROOT_CLOCK left it unfilled
            // at `swap_pos`, so only slot updates that need no clock join it.
            let clock_filled = !self.fires_without_clock(&trigger, update.at_bar);
            self.apply_ready_slot_updates(swap_pos, written_at_call, clock_filled);
            self.apply_patch_update(update, swap_pos);
            self.transport_meter.write_applied_update_id(applied_id);
            self.transport_meter.write_landed_update_id(applied_id);
            // ROOT_CLOCK's transport state carries across the swap via
            // `transfer_state_from`. Fill this callback's remaining range from
            // `swap_pos` forward under the NEW patch's params. On a quantized
            // swap the trigger sample was already computed while scanning, so
            // recomputing it here runs the clock one sample ahead — a
            // bounded, sub-0.03 ms offset; an Immediate swap's clock arrives
            // untouched and fills exactly once.
            if let Some(root_clock) = self.patch.sampleables.get(&*ROOT_CLOCK_ID) {
                root_clock.set_initial_index(swap_pos);
            }
            self.eager_fill_clock(swap_pos, eager_end, written_at_call);
            return true;
        }
        due.slots == Some(swap_pos)
            && self.apply_ready_slot_updates(swap_pos, written_at_call, true)
    }
}
