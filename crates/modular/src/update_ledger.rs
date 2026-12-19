//! What became of each run sent to the engine. A whole patch update settles
//! by the update ids the audio thread reports applied and cancelled; a slot
//! run settles slot by slot, by the outcome the audio thread reports for each
//! slot update. A slot that fires puts its params in the playing patch, so
//! later edits rebuild from what plays, and promotes its editor metadata.

use std::collections::VecDeque;

use napi_derive::napi;

use super::slot_outcomes::{SlotOutcome, SlotOutcomeKind};
use super::{AudioState, ModuleStateMetaCache};
use crate::Synthesizer;
use crate::commands::QueuedTrigger;
use crate::patch_edits::{EditTarget, ModuleParams, PatchEditState};
use modular_core::patch::Settlement;

/// A run sent as slot updates, while any of them waits on the audio thread.
/// Which of its slots still wait is the ledger's record of the run.
pub(crate) struct PendingSlotRun {
    pub(crate) update_id: u64,
    /// The playing patch its slot updates were settled against.
    pub(crate) base_update_id: u64,
    pub(crate) trigger: QueuedTrigger,
    pub(crate) at_bar: Option<f64>,
    /// A cancel was sent, so no edit sent after it reaches this run.
    pub(crate) cancel_requested: bool,
    /// The type and params of each module of the waiting slots, by id: as
    /// the run built them, with every edit since applied.
    pub(crate) modules: ModuleParams,
}

impl PendingSlotRun {
    pub(crate) fn target<'a>(&'a self, settlement: &'a Settlement) -> EditTarget<'a> {
        EditTarget {
            update_id: self.update_id,
            settlement,
            modules: &self.modules,
            queued: true,
        }
    }
}

/// Where a run stands.
#[napi(string_enum = "camelCase")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpdateStatus {
    /// Waiting on the audio thread.
    Pending,
    /// Playing or played until replaced: a whole update that applied or a
    /// slot run with at least one slot fired.
    Applied,
    /// Never played.
    Cancelled,
}

/// Where run `update_id` stands, and the ids of the slots it fired.
#[napi(object)]
pub struct UpdateOutcome {
    pub update_id: f64,
    pub status: UpdateStatus,
    /// The slots of a slot run whose updates fired; empty for a whole update.
    pub fired_slots: Vec<String>,
}

/// One slot a slot run sent: its index in the playing patch's slots, its id,
/// the ids of its modules while it waits, and its outcome once known.
pub(crate) struct SlotRecord {
    pub(crate) index: u32,
    pub(crate) id: String,
    pub(crate) module_ids: Vec<String>,
    pub(crate) outcome: Option<SlotOutcomeKind>,
}

impl SlotRecord {
    pub(crate) fn sent(index: u32, id: String, module_ids: Vec<String>) -> Self {
        Self {
            index,
            id,
            module_ids,
            outcome: None,
        }
    }
}

/// A slot update that just settled: its modules' ids, and whether it was its
/// run's last waiting slot.
struct SettledRecord {
    module_ids: Vec<String>,
    run_settled: bool,
}

struct RunRecord {
    update_id: u64,
    /// `None` for a whole update.
    slots: Option<Vec<SlotRecord>>,
    status: UpdateStatus,
}

/// Recent runs, oldest first.
#[derive(Default)]
pub(crate) struct UpdateLedger {
    runs: VecDeque<RunRecord>,
}

/// Runs the ledger remembers; older ones answer by the whole update ids. Far
/// more than the slot runs that can wait at once, one per queued slot update,
/// so a full ledger always holds a settled run to forget first.
const LEDGER_RUNS: usize = 256;

impl UpdateLedger {
    fn push(&mut self, record: RunRecord) {
        if self.runs.len() == LEDGER_RUNS {
            let oldest_settled = self
                .runs
                .iter()
                .position(|run| run.status != UpdateStatus::Pending)
                .unwrap_or(0);
            self.runs.remove(oldest_settled);
        }
        self.runs.push_back(record);
    }

    pub(crate) fn record_whole(&mut self, update_id: u64) {
        self.push(RunRecord {
            update_id,
            slots: None,
            status: UpdateStatus::Pending,
        });
    }

    /// Record a slot run sending `slots`. A run that sends none changed
    /// nothing, and stands applied.
    pub(crate) fn record_slots(&mut self, update_id: u64, slots: Vec<SlotRecord>) {
        let status = if slots.is_empty() {
            UpdateStatus::Applied
        } else {
            UpdateStatus::Pending
        };
        self.push(RunRecord {
            update_id,
            slots: Some(slots),
            status,
        });
    }

    /// The indexes of slot run `update_id`'s slots still waiting.
    pub(crate) fn waiting_slots(&self, update_id: u64) -> impl Iterator<Item = u32> + '_ {
        self.runs
            .iter()
            .filter(move |run| run.update_id == update_id)
            .flat_map(|run| run.slots.iter().flatten())
            .filter(|slot| slot.outcome.is_none())
            .map(|slot| slot.index)
    }

    /// Whether the ledger remembers `update_id` as a slot run.
    pub(crate) fn is_slot_run(&self, update_id: u64) -> bool {
        self.runs
            .iter()
            .any(|run| run.update_id == update_id && run.slots.is_some())
    }

    /// Record `outcome` for a waiting slot. `None` when no slot of a run the
    /// ledger remembers waits at that index.
    fn settle_slot(&mut self, outcome: SlotOutcome) -> Option<SettledRecord> {
        let run = self
            .runs
            .iter_mut()
            .find(|run| run.update_id == outcome.update_id)?;
        let slots = run.slots.as_mut()?;
        let slot = slots
            .iter_mut()
            .find(|slot| slot.index == outcome.slot_index && slot.outcome.is_none())?;
        slot.outcome = Some(outcome.kind);
        let module_ids = std::mem::take(&mut slot.module_ids);
        let run_settled = slots.iter().all(|slot| slot.outcome.is_some());
        if run_settled {
            run.status = if slots
                .iter()
                .any(|slot| slot.outcome == Some(SlotOutcomeKind::Fired))
            {
                UpdateStatus::Applied
            } else {
                UpdateStatus::Cancelled
            };
        }
        Some(SettledRecord {
            module_ids,
            run_settled,
        })
    }

    /// Settle the whole updates waiting on the audio thread: applied once
    /// the applied id reaches them, since a newer update that applied carries
    /// any it superseded, and cancelled once a cancel reaches them first.
    fn settle_wholes(&mut self, applied: u64, cancelled: u64) {
        for run in &mut self.runs {
            if run.slots.is_none() && run.status == UpdateStatus::Pending {
                run.status = whole_status(run.update_id, applied, cancelled);
            }
        }
    }

    fn outcome(&self, update_id: u64, applied: u64, cancelled: u64) -> UpdateOutcome {
        let (status, fired_slots) = match self.runs.iter().find(|run| run.update_id == update_id) {
            Some(run) => (
                run.status,
                run.slots
                    .iter()
                    .flatten()
                    .filter(|slot| slot.outcome == Some(SlotOutcomeKind::Fired))
                    .map(|slot| slot.id.clone())
                    .collect(),
            ),
            None => (whole_status(update_id, applied, cancelled), Vec::new()),
        };
        UpdateOutcome {
            update_id: update_id as f64,
            status,
            fired_slots,
        }
    }
}

fn whole_status(update_id: u64, applied: u64, cancelled: u64) -> UpdateStatus {
    if applied >= update_id {
        UpdateStatus::Applied
    } else if cancelled >= update_id {
        UpdateStatus::Cancelled
    } else {
        UpdateStatus::Pending
    }
}

/// A slot of a run that left the audio thread's queue.
pub(crate) struct SettledSlot {
    update_id: u64,
    base_update_id: u64,
    module_ids: Vec<String>,
    fired: bool,
}

impl PatchEditState {
    /// Settle one slot update: record its outcome, and when it fired over
    /// `patches[0]`, store its modules' params there. `None` for a slot of
    /// no waiting run.
    fn settle_slot(&mut self, outcome: SlotOutcome) -> Option<SettledSlot> {
        let run_index = self
            .pending_slots
            .iter()
            .position(|run| run.update_id == outcome.update_id)?;
        let SettledRecord {
            module_ids,
            run_settled,
        } = self.ledger.settle_slot(outcome)?;
        let run = &mut self.pending_slots[run_index];
        let params: Vec<_> = module_ids
            .iter()
            .filter_map(|id| run.modules.remove_entry(id))
            .collect();
        let base_update_id = run.base_update_id;
        if run_settled {
            self.pending_slots.remove(run_index);
        }
        let fired = outcome.kind == SlotOutcomeKind::Fired;
        if fired
            && let Some(playing) = self.patches.first_mut()
            && playing.update_id == base_update_id
        {
            playing.modules.extend(params);
        }
        Some(SettledSlot {
            update_id: outcome.update_id,
            base_update_id,
            module_ids,
            fired,
        })
    }

    /// Settle as discarded every slot of the waiting runs `stale` picks.
    fn discard_runs(
        &mut self,
        stale: impl Fn(&PendingSlotRun) -> bool,
        settled: &mut Vec<SettledSlot>,
    ) {
        let outcomes: Vec<SlotOutcome> = self
            .pending_slots
            .iter()
            .filter(|run| stale(run))
            .flat_map(|run| {
                self.ledger
                    .waiting_slots(run.update_id)
                    .map(|slot_index| SlotOutcome {
                        update_id: run.update_id,
                        slot_index,
                        kind: SlotOutcomeKind::Discarded,
                    })
            })
            .collect();
        settled.extend(outcomes.into_iter().filter_map(|o| self.settle_slot(o)));
    }
}

impl ModuleStateMetaCache {
    /// Promote the metadata of a slot that fired over the patch `live`
    /// belongs to, and forget it otherwise. Call after `promote_if_applied`.
    fn settle_slot(&mut self, settled: &SettledSlot) {
        let Some(index) = self
            .slot_pending
            .iter()
            .position(|(update_id, _)| *update_id == settled.update_id)
        else {
            return;
        };
        let promote = settled.fired && settled.base_update_id == self.live_update_id;
        let metas = &mut self.slot_pending[index].1;
        for id in &settled.module_ids {
            if let Some(meta) = metas.remove(id)
                && promote
            {
                self.live.insert(id.clone(), meta);
            }
        }
        if metas.is_empty() {
            self.slot_pending.remove(index);
        }
    }
}

impl AudioState {
    /// Settle the slot updates the audio thread reported on, and every slot
    /// of a run settled for a patch a newer whole update replaced, whose
    /// outcome the ring may have lost. Main thread.
    pub(super) fn drain_slot_outcomes(&self, state: &mut PatchEditState) {
        // Read before draining: every outcome reported before this update
        // applied is then in the ring.
        let applied = self.transport_meter.read_applied_update_id();
        let cancelled = self.transport_meter.read_cancelled_update_id();
        let outcomes = self.slot_outcomes.drain();
        let mut settled: Vec<SettledSlot> = outcomes
            .into_iter()
            .filter_map(|outcome| state.settle_slot(outcome))
            .collect();
        state.discard_runs(|run| run.base_update_id < applied, &mut settled);
        state.ledger.settle_wholes(applied, cancelled);
        self.settle_slot_metas(&settled);
    }

    /// Settle `outcomes`, which never reached the audio thread. Main thread.
    pub(super) fn settle_slot_outcomes(
        &self,
        state: &mut PatchEditState,
        outcomes: Vec<SlotOutcome>,
    ) {
        let settled: Vec<SettledSlot> = outcomes
            .into_iter()
            .filter_map(|outcome| state.settle_slot(outcome))
            .collect();
        self.settle_slot_metas(&settled);
    }

    /// Settle every waiting slot run as discarded, as a stop does on the
    /// audio thread. Main thread.
    pub(super) fn discard_slot_runs(&self, state: &mut PatchEditState) {
        let mut settled = Vec::new();
        state.discard_runs(|_| true, &mut settled);
        self.settle_slot_metas(&settled);
    }

    fn settle_slot_metas(&self, settled: &[SettledSlot]) {
        if settled.is_empty() {
            return;
        }
        let mut states = self.module_states.lock();
        let mut meta = self.module_state_meta.lock();
        meta.promote_if_applied(&mut states, self.transport_meter.read_applied_update_id());
        for slot in settled {
            meta.settle_slot(slot);
        }
    }

    pub(super) fn update_outcomes(&self, update_ids: &[u64]) -> Vec<UpdateOutcome> {
        let mut state = self.patch_edits.lock();
        self.prune_patches(&mut state);
        let applied = self.transport_meter.read_applied_update_id();
        let cancelled = self.transport_meter.read_cancelled_update_id();
        update_ids
            .iter()
            .map(|&update_id| state.ledger.outcome(update_id, applied, cancelled))
            .collect()
    }
}

#[napi]
impl Synthesizer {
    /// Where each run in `update_ids` stands: pending while any of its
    /// updates waits on the audio thread, applied once a whole update applied
    /// or any slot of a slot run fired, and cancelled when none ever plays.
    #[napi]
    pub fn update_outcomes(&self, update_ids: Vec<f64>) -> Vec<UpdateOutcome> {
        let ids: Vec<u64> = update_ids.into_iter().map(|id| id as u64).collect();
        self.state.update_outcomes(&ids)
    }
}

#[cfg(test)]
#[path = "update_ledger_tests.rs"]
mod tests;
