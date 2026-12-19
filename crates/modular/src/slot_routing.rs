//! Which path a committed run takes onto the audio thread. A run that settles
//! exactly as the playing patch and changes only modules of slots that do not
//! own ROOT_CLOCK swaps those slots in alone, each slot update waiting on the
//! run's trigger; any other run is a whole patch update, which never lands
//! before a slot update already waiting.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use modular_core::drawing::DrawingTable;
use modular_core::params::ARGUMENT_SPANS_KEY;
use modular_core::types::{CableSource, ROOT_CLOCK_ID, Scope, VuMeterSpec, WavData};
use napi_derive::napi;
use serde_json::Value;

use super::slot_outcomes::{SlotOutcome, SlotOutcomeKind};
use super::update_ledger::{PendingSlotRun, SlotRecord};
use super::{AudioState, CommitTiming, PreparedPatch};
use crate::commands::{GraphCommand, QueuedTrigger, SlotUpdate};
use crate::patch_edits::PatchEditState;

/// What a patch shares with the engine beyond its modules' params: its cables,
/// the outputs scopes and meters read, the MIDI devices it listens to and the
/// resources its modules resolve when connected.
#[derive(Default)]
pub(crate) struct Wiring {
    /// Every cable as `(consumer, producer, port)`, sorted.
    edges: Vec<(String, String, String)>,
    scopes: Vec<Scope>,
    vu_meters: Vec<VuMeterSpec>,
    /// The MIDI devices listened to, and whether every device is.
    midi: (HashSet<String>, bool),
    wav_data: HashMap<String, Arc<WavData>>,
    drawing_data: HashMap<String, Arc<DrawingTable>>,
}

impl Wiring {
    pub(crate) fn new(
        cables: &HashMap<String, Vec<CableSource>>,
        scopes: Vec<Scope>,
        vu_meters: Vec<VuMeterSpec>,
        midi: (HashSet<String>, bool),
        wav_data: &HashMap<String, Arc<WavData>>,
        drawing_data: &HashMap<String, Arc<DrawingTable>>,
    ) -> Self {
        let mut edges: Vec<_> = cables
            .iter()
            .flat_map(|(consumer, sources)| {
                sources
                    .iter()
                    .map(|source| (consumer.clone(), source.module.clone(), source.port.clone()))
            })
            .collect();
        edges.sort_unstable();
        edges.dedup();
        Self {
            edges,
            scopes,
            vu_meters,
            midi,
            wav_data: wav_data.clone(),
            drawing_data: drawing_data.clone(),
        }
    }

    /// Whether modules of a patch wired as `next` can play in this patch: the
    /// same cables, taps and MIDI devices, and every resource `next` can
    /// resolve resolves to the same data here.
    fn carries(&self, next: &Wiring) -> bool {
        fn holds<T>(here: &HashMap<String, Arc<T>>, next: &HashMap<String, Arc<T>>) -> bool {
            next.iter()
                .all(|(key, data)| here.get(key).is_some_and(|own| Arc::ptr_eq(own, data)))
        }
        self.edges == next.edges
            && self.scopes == next.scopes
            && self.vu_meters == next.vu_meters
            && self.midi == next.midi
            && holds(&self.wav_data, &next.wav_data)
            && holds(&self.drawing_data, &next.drawing_data)
    }
}

/// How a committed run reaches the audio thread.
#[napi(string_enum = "camelCase")]
pub enum UpdateRoute {
    /// One patch update replacing the playing patch.
    Whole,
    /// One slot update per changed slot swapped into the playing patch.
    Slots,
}

/// The route a committed run took and when it lands.
#[napi(object)]
pub struct PatchCommit {
    pub route: UpdateRoute,
    /// The trigger the run waits on, raised for a whole update to the latest
    /// slot update already waiting.
    pub trigger: QueuedTrigger,
    /// The bar the run waits for, on the session clock or ROOT_CLOCK, raised
    /// likewise.
    pub at_bar: Option<f64>,
    /// The run waits for a bar or beat rather than landing at once.
    pub queued: bool,
    /// The ids of the slots a slot run sent; empty for a whole update.
    pub slots: Vec<String>,
}

fn rank(trigger: &QueuedTrigger) -> u8 {
    match trigger {
        QueuedTrigger::Immediate => 0,
        QueuedTrigger::NextBeat => 1,
        QueuedTrigger::NextBar => 2,
    }
}

fn waits(trigger: &QueuedTrigger, at_bar: Option<f64>) -> bool {
    !matches!(trigger, QueuedTrigger::Immediate) || at_bar.is_some()
}

/// The slots of the playing patch, by index, whose modules `prepared` changes,
/// or `None` when it must replace the playing patch whole: a patch update is
/// still waiting on the audio thread (`applied` is the last update id it
/// applied), or `prepared` differs from the playing patch in anything but
/// params of modules in slots that do not own ROOT_CLOCK, or settles any
/// module differently. A module changes when its params play differently from
/// the latest sent for it: the newest slot run waiting to fire with it, else
/// the playing patch. Call after `prune` returned true.
pub(crate) fn changed_slots(
    state: &PatchEditState,
    prepared: &PreparedPatch,
    applied: u64,
) -> Option<Vec<usize>> {
    let [playing] = state.patches.as_slice() else {
        return None;
    };
    if playing.update_id > applied {
        return None;
    }
    let structure = playing.structure.as_ref()?;
    if prepared.structure.as_ref() != Some(structure)
        || !prepared.remaps.is_empty()
        || prepared.modules.len() != playing.modules.len()
        || prepared.settlement != playing.settlement
        || !playing.wiring.carries(&prepared.wiring)
    {
        return None;
    }
    let owners: HashMap<&str, usize> = structure
        .slots
        .iter()
        .enumerate()
        .flat_map(|(index, slot)| slot.module_ids.iter().map(move |id| (id.as_str(), index)))
        .collect();
    let runs: Vec<&PendingSlotRun> = state.waiting_runs().collect();
    let mut changed = BTreeSet::new();
    for (id, (module_type, params)) in &prepared.modules {
        let (playing_type, playing_params) = playing.modules.get(id)?;
        if playing_type != module_type {
            return None;
        }
        let latest = runs
            .iter()
            .rev()
            .find_map(|run| run.modules.get(id))
            .map_or(playing_params, |(_, params)| params);
        if plays_same(latest, params) {
            continue;
        }
        let slot = *owners.get(id.as_str())?;
        if structure.slots[slot].module_ids.contains(&ROOT_CLOCK_ID) {
            return None;
        }
        changed.insert(slot);
    }
    Some(changed.into_iter().collect())
}

/// Whether two params of one module play the same. Their argument spans
/// only place the module in the editor's text, so an edit above it, which
/// moves them, changes nothing it plays.
fn plays_same(a: &Value, b: &Value) -> bool {
    let (Value::Object(a), Value::Object(b)) = (a, b) else {
        return a == b;
    };
    let played = |map: &serde_json::Map<String, Value>| {
        map.keys().filter(|key| *key != ARGUMENT_SPANS_KEY).count()
    };
    played(a) == played(b)
        && a.iter()
            .all(|(key, value)| key == ARGUMENT_SPANS_KEY || b.get(key) == Some(value))
}

/// `timing` raised to the latest trigger and bar of the slot runs waiting to
/// fire, so a whole update lands with the last of them rather than before.
pub(crate) fn behind_waiting_runs(
    state: &PatchEditState,
    mut timing: CommitTiming,
) -> CommitTiming {
    for run in state.waiting_runs() {
        if rank(&run.trigger) > rank(&timing.trigger) {
            timing.trigger = run.trigger;
        }
        if let Some(bar) = run.at_bar {
            timing.at_bar = Some(timing.at_bar.map_or(bar, |own| own.max(bar)));
        }
    }
    timing
}

impl PatchCommit {
    pub(crate) fn whole(timing: &CommitTiming) -> Self {
        Self {
            route: UpdateRoute::Whole,
            trigger: timing.trigger,
            at_bar: timing.at_bar,
            queued: waits(&timing.trigger, timing.at_bar),
            slots: Vec::new(),
        }
    }
}

impl AudioState {
    /// Send each of `slots` (indexes into the playing patch's slots, from
    /// [`changed_slots`]) as a slot update built from `prepared`'s modules,
    /// and free the rest of `prepared` here on the main thread. Main thread,
    /// with `state` pruned.
    pub(super) fn commit_slots(
        &self,
        state: &mut PatchEditState,
        prepared: PreparedPatch,
        slots: Vec<usize>,
        timing: CommitTiming,
    ) -> PatchCommit {
        let PreparedPatch {
            mut update,
            modules,
            structure,
            mut state_metas,
            mut state_live,
            ..
        } = prepared;
        let CommitTiming {
            trigger, at_bar, ..
        } = timing;
        let update_id = update.update_id;
        let mut run = PendingSlotRun {
            update_id,
            base_update_id: state.patches[0].update_id,
            trigger,
            at_bar,
            cancel_requested: false,
            modules: HashMap::new(),
        };
        let mut records = Vec::with_capacity(slots.len());
        let mut metas = HashMap::new();
        let mut lives = Vec::new();
        let mut commands = Vec::with_capacity(slots.len());
        for (index, slot) in structure
            .iter()
            .flat_map(|structure| &structure.slots)
            .enumerate()
            .filter(|(index, _)| slots.contains(index))
        {
            let mut built = Vec::with_capacity(slot.module_ids.len());
            for id in &slot.module_ids {
                let Some(module) = update.new_patch.sampleables.remove(id) else {
                    continue;
                };
                let skip_transfer = matches!(update.transfer_sources.get(id), Some(None));
                built.push((id.clone(), module, skip_transfer));
                if let Some(entry) = modules.get(id) {
                    run.modules.insert(id.clone(), entry.clone());
                }
                if let Some(meta) = state_metas.remove(id) {
                    metas.insert(id.clone(), meta);
                }
                if let Some(live) = state_live.remove(id) {
                    lives.push((id.clone(), live));
                }
            }
            let slot_index = index as u32;
            records.push(SlotRecord::sent(
                slot_index,
                slot.id.clone(),
                slot.module_ids.clone(),
            ));
            commands.push(SlotUpdate {
                update_id,
                slot_index,
                base_update_id: run.base_update_id,
                modules: built,
                at_bar,
            });
        }

        if !metas.is_empty() || !lives.is_empty() {
            let mut states = self.module_states.lock();
            let mut meta = self.module_state_meta.lock();
            meta.promote_if_applied(&mut states, self.transport_meter.read_applied_update_id());
            // The audio thread writes only into slots that exist, so a module
            // the run makes stateful gets its slot before the run can fire.
            for (id, live) in lives {
                states.entry(id).or_insert(live);
            }
            if !metas.is_empty() {
                meta.slot_pending.push((update_id, metas));
            }
        }
        let sent_ids = records.iter().map(|record| record.id.clone()).collect();
        let sends = !records.is_empty();
        state.ledger.record_slots(update_id, records);
        let queued = sends && waits(&trigger, at_bar);
        if sends {
            state.pending_slots.push(run);
        }

        let mut unsent = Vec::new();
        for slot_update in commands {
            let slot_index = slot_update.slot_index;
            let sent = self.send_command(GraphCommand::QueuedSlotUpdate {
                update: Box::new(slot_update),
                trigger,
            });
            if sent.is_err() {
                unsent.push(SlotOutcome {
                    update_id,
                    slot_index,
                    kind: SlotOutcomeKind::Dropped,
                });
            }
        }
        self.settle_slot_outcomes(state, unsent);
        self.pool_scope_rings(update);
        PatchCommit {
            route: UpdateRoute::Slots,
            trigger,
            at_bar,
            queued,
            slots: sent_ids,
        }
    }

    /// The playing patch's structure.
    #[cfg(test)]
    pub(crate) fn get_patch_structure(&self) -> Option<crate::patch_slots::PatchStructureState> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return None;
        }
        state.patches.first().and_then(|p| p.structure.clone())
    }
}

#[cfg(test)]
#[path = "slot_routing_tests.rs"]
mod tests;
