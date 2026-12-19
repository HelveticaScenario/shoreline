//! Command queue types for audio thread communication.
//!
//! This module defines the commands sent from the main thread to the audio thread,
//! and the errors reported back from the audio thread.

use modular_core::patch::Patch;
use modular_core::profiling::ModuleProfileAccum;
use modular_core::types::{ModuleIdRemap, PreviousIds, Sampleable};
use napi::Error;
use napi_derive::napi;
use rtrb::PushError;
use std::collections::HashMap;

use crate::audio::{CommandProducer, ScopeStash, ScopeState, VuMeterState};
use crate::link::LinkResources;
use crate::session_clock::SessionClockConfig;

/// When a queued patch update should be applied.
#[napi(string_enum)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QueuedTrigger {
    /// Apply immediately (no waiting).
    Immediate,
    /// Apply at the start of the next bar (ROOT_CLOCK bar_trigger).
    NextBar,
    /// Apply at the next beat (ROOT_CLOCK beat_trigger).
    NextBeat,
}

/// Transport/meter values extracted from the patch's ROOT_CLOCK, carried to the
/// audio thread so the meter write and the Link tempo push happen at apply time,
/// atomically with the module swap. `None` when the patch has no ROOT_CLOCK.
pub(crate) struct TransportMeta {
    /// Tempo in BPM.
    pub tempo: f64,
    /// Time signature numerator (beats per bar).
    pub numerator: u32,
    /// Time signature denominator (beat value).
    pub denominator: u32,
    /// The DSL explicitly called `$setTempo` — push `tempo` to Link on apply.
    pub tempo_set: bool,
}

/// A single atomic patch update - always processed as a complete unit.
///
/// This struct ensures the audio thread receives a complete, consistent batch of changes.
/// The main thread computes the entire diff and sends it as one unit.
#[derive(Default)]
pub(crate) struct PatchUpdate {
    /// Unique ID for this update, used to track apply/discard on the audio thread.
    pub update_id: u64,

    /// The complete new patch, fully constructed and with message listeners
    /// registered on the main thread, but not yet connected.
    pub new_patch: Patch,

    /// Module IDs in cache-efficient processing order (producers before the
    /// consumers that read them), computed on the main thread by
    /// `graph_analysis::analyze`. The audio thread resolves these to a
    /// contiguous pointer list it walks every block to force-process every
    /// module — including ones not reachable from the output or any scope.
    pub process_order_ids: Vec<String>,

    /// ID remappings (applied before inserts/deletes)
    pub transfer_sources: HashMap<String, Option<String>>,

    /// The track gates this update closes. While it waits for a bar or beat,
    /// the playing patch's gates under these ids (or their remap sources)
    /// fade so they land shut on the swap.
    pub closing_gates: Vec<crate::track_gates::ClosingGate>,

    /// The complete next scope membership (buffers and multi-lane groups),
    /// built on the main thread with a fresh or pooled buffer per key. At apply
    /// time the audio thread moves each carried-over key's live buffer into
    /// this state in place (no allocation) and swaps the whole state in — it
    /// never inserts into or removes from the shared collection. The displaced
    /// state rides this update back through the garbage queue.
    pub scope_next: ScopeState,

    /// Stash storage sized for `scope_next`'s taps, swapped in alongside it;
    /// the displaced stash rides this update back through the garbage queue.
    pub scope_stash_next: ScopeStash,

    /// The complete next VU meter membership, built on the main thread with
    /// running levels carried over from matching current entries. The audio
    /// thread swaps this in wholesale; the displaced Vec rides this update
    /// back through the garbage queue.
    pub vu_next: Vec<VuMeterState>,

    /// Empty, main-thread-allocated storage for the audio thread's processing
    /// order pointer list, with capacity for `process_order_ids.len()` entries
    /// so resolving the pointers never grows a Vec on the audio thread. The
    /// displaced list rides this update back through the garbage queue.
    pub process_order_scratch: Vec<crate::audio::ProcessHandle>,

    /// Tempo/time-signature for the meter + Link, applied when this update is
    /// applied. `None` when the patch has no ROOT_CLOCK.
    pub transport_meta: Option<TransportMeta>,

    /// Restart ROOT_CLOCK's transport when this update applies.
    pub reset_clock: bool,

    /// When set, hold this update until the session timeline, or without
    /// one ROOT_CLOCK's bar position, reaches `at_bar` (bars).
    pub at_bar: Option<f64>,

    /// Pre-allocated TLS profiler records map, one entry per constructed module
    /// id. Consumed by `profiling::swap_records` on the audio thread; the
    /// evicted map flows back via the garbage queue. Always populated, even
    /// when profiling is disabled — the swap maintains the audio-thread
    /// allocation invariant for the next enable.
    pub profile_records_seed: HashMap<String, ModuleProfileAccum>,

    /// Pre-allocated map for the cross-thread `ModuleProfileCollection`,
    /// consumed by `profiling::try_swap_shared`. Same key set as
    /// `profile_records_seed`; held separately because each swap consumes
    /// its operand.
    pub profile_shared_seed: HashMap<String, ModuleProfileAccum>,
}

impl PatchUpdate {
    pub(crate) fn set_remaps(&mut self, remaps: &[ModuleIdRemap]) {
        self.transfer_sources.clear();
        for remap in remaps {
            self.transfer_sources
                .insert(remap.to.clone(), Some(remap.from.clone()));
        }
        for remap in remaps {
            self.transfer_sources
                .entry(remap.from.clone())
                .or_insert(None);
        }
    }
}

/// [`PatchUpdate::transfer_sources`] read as a [`PreviousIds`]: each incoming
/// module id resolves to the live module it takes state from — its remap
/// source, nothing when flagged fresh, else itself.
pub(crate) struct TransferSourceIds<'a>(pub &'a HashMap<String, Option<String>>);

impl PreviousIds for TransferSourceIds<'_> {
    fn previous<'b>(&'b self, id: &'b str) -> Option<&'b str> {
        match self.0.get(id) {
            Some(Some(old_id)) => Some(old_id.as_str()),
            Some(None) => None,
            None => Some(id),
        }
    }
}

/// Pre-built replacement modules for the modules one slot (a top-level patch
/// statement) owns, from a run whose patch settles exactly as the playing one
/// (see `slot_routing`).
///
/// Applied on the audio thread with zero allocation by swapping each module in
/// place, transferring state, reconnecting, and stowing every displaced module
/// back into `modules` (the husk) for main-thread drop via `GarbageItem::SlotUpdate`.
pub(crate) struct SlotUpdate {
    /// The run this slot update belongs to.
    pub(crate) update_id: u64,
    /// The slot's index in the playing patch's slots.
    pub(crate) slot_index: u32,
    /// The playing patch `update_id` this slot update was settled against.
    pub(crate) base_update_id: u64,
    /// `(module_id, new_module, skip_state_transfer)` for every module the
    /// slot owns. After apply, this carries the displaced old modules back to
    /// the main thread for drop.
    pub(crate) modules: Vec<(String, Box<dyn Sampleable>, bool)>,
    /// The bar it waits for, as [`PatchUpdate::at_bar`].
    pub(crate) at_bar: Option<f64>,
}

impl std::fmt::Debug for SlotUpdate {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SlotUpdate")
            .field("update_id", &self.update_id)
            .field("slot_index", &self.slot_index)
            .field("base_update_id", &self.base_update_id)
            .finish_non_exhaustive()
    }
}

/// Commands sent to audio thread via the command queue.
pub(crate) enum GraphCommand {
    /// Queued patch update - stored and applied when the trigger condition is met.
    /// `Immediate` applies on the next frame; `NextBar`/`NextBeat` wait for
    /// ROOT_CLOCK's bar_trigger or beat_trigger output respectively.
    QueuedPatchUpdate {
        update: Box<PatchUpdate>,
        trigger: QueuedTrigger,
    },

    /// Queued per-slot update with its own quantization trigger. Distinct
    /// slots may wait on different musical boundaries (`Immediate`,
    /// `NextBeat`, `NextBar`, or `at_bar`) at once.
    QueuedSlotUpdate {
        update: Box<SlotUpdate>,
        trigger: QueuedTrigger,
    },

    /// Discard the queued patch update, if any, so the playing patch keeps
    /// running. A no-op once the update has applied.
    CancelQueuedUpdate,

    /// Lightweight single-module update (e.g., slider changes).
    /// The module is pre-constructed on the main thread; the audio thread
    /// does state transfer + replacement, then reconnects.
    SingleModuleUpdate {
        module_id: String,
        module: Box<dyn Sampleable>,
        /// The update the module was settled for: it replaces its
        /// predecessor in that update, a queued patch or slot update or the
        /// playing patch, and in no other.
        update_id: u64,
    },

    /// Transport control: start playback. When `at_bar` is `Some(bar)` and the
    /// multiplayer session clock is active, arms playback to release at `bar`.
    Start { at_bar: Option<f64> },

    /// Transport control: stop playback
    Stop,

    /// Clear the entire patch (used when stopped to reset state). Carries a
    /// fresh main-thread-built patch (hidden audio-in + listeners already
    /// registered) so the audio thread only swaps and ships the old patch to
    /// the garbage queue — it never constructs or deallocates anything.
    ClearPatch { fresh_patch: Patch },

    /// Install or remove the live Ableton Link session.
    ///
    /// `Some(resources)` hands a fully constructed and enabled `AblLink`
    /// (alongside its `HostTimeFilter` and `SessionState`) to the audio thread.
    /// `None` tells the audio thread to relinquish its current resources.
    ///
    /// Construction, `enable()`, and drop of `AblLink` are documented as
    /// realtime-unsafe by Ableton and must run on the main thread. The audio
    /// thread only ever uses the RT-safe capture/commit/clock_micros API on
    /// the resources it holds. Old resources removed by this command are
    /// pushed to the garbage queue so the main thread can drop them safely.
    SetLink(Option<Box<LinkResources>>),

    /// Install or clear the networked multiplayer session clock.
    SetSessionClock(Option<SessionClockConfig>),
}

/// Error types that can be reported from the audio thread back to the main thread.
#[derive(Debug)]
pub(crate) enum AudioError {
    GarbageQueueFull {
        message: PushError<GarbageItem>,
    },
    MessageDispatchFailed {
        message: Error,
    },
    /// A slot update arrived while every queued slot update entry was taken,
    /// and was dropped; it rides back here for deallocation.
    SlotUpdateDropped {
        update: Box<SlotUpdate>,
    },
}

impl std::fmt::Display for AudioError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AudioError::GarbageQueueFull { message } => {
                write!(
                    f,
                    "Failed to push a garbage item to the garbage lane: {}",
                    message
                )
            }
            AudioError::MessageDispatchFailed { message } => {
                write!(f, "Failed to dispatch message: {}", message)
            }
            AudioError::SlotUpdateDropped { update } => {
                write!(
                    f,
                    "Dropped update {}'s change to slot {}: too many slot updates were waiting",
                    update.update_id, update.slot_index
                )
            }
        }
    }
}

impl std::error::Error for AudioError {}

/// Capacity for the command queue (main → audio)
pub(crate) const COMMAND_QUEUE_CAPACITY: usize = 1024;

/// Queue slots single-module updates leave free, so patch, transport and
/// Link commands still fit while the engine is not draining the queue, as
/// while its output device is disconnected.
pub(crate) const COMMAND_QUEUE_RESERVE: usize = 64;

/// A single-module update waiting for room in the command queue.
struct ParkedModule {
    module_id: String,
    module: Box<dyn Sampleable>,
    update_id: u64,
}

/// The main thread's end of the command queue. Single-module updates (a
/// slider drag, a video region's level) can outpace an engine that is not
/// running, so while the queue is short of room they wait here, the latest
/// per module and patch update, and go out ahead of the next command once
/// there is room.
pub(crate) struct CommandSender {
    tx: CommandProducer,
    parked: Vec<ParkedModule>,
}

impl CommandSender {
    pub(crate) fn new(tx: CommandProducer) -> Self {
        Self {
            tx,
            parked: Vec::new(),
        }
    }

    /// Send the parked module updates, as far as there is room.
    pub(crate) fn flush(&mut self) {
        let room = self
            .tx
            .slots()
            .saturating_sub(COMMAND_QUEUE_RESERVE)
            .min(self.parked.len());
        for parked in self.parked.drain(..room) {
            let pushed = self.tx.push(GraphCommand::SingleModuleUpdate {
                module_id: parked.module_id,
                module: parked.module,
                update_id: parked.update_id,
            });
            debug_assert!(pushed.is_ok());
        }
    }

    /// Send `command` after the parked module updates.
    pub(crate) fn send(&mut self, command: GraphCommand) -> napi::Result<()> {
        self.flush();
        self.tx.push(command).map_err(|_| {
            napi::Error::from_reason(
                "Command queue full - audio thread may be overloaded".to_string(),
            )
        })
    }

    /// Park a rebuilt module, replacing any parked rebuild of it for the
    /// same patch update, then send what there is room for.
    pub(crate) fn send_module_update(
        &mut self,
        module_id: String,
        module: Box<dyn Sampleable>,
        update_id: u64,
    ) {
        match self
            .parked
            .iter_mut()
            .find(|parked| parked.module_id == module_id && parked.update_id == update_id)
        {
            Some(parked) => parked.module = module,
            None => self.parked.push(ParkedModule {
                module_id,
                module,
                update_id,
            }),
        }
        self.flush();
    }
}

/// Capacity for the error queue (audio → main)
pub(crate) const ERROR_QUEUE_CAPACITY: usize = 256;

/// Items to be deallocated on the main thread instead of the audio thread.
/// The audio thread pushes removed modules here; the main thread drains and drops them.
/// Fields are intentionally never read — the value of this type is in its `Drop`.
#[allow(dead_code)]
pub(crate) enum GarbageItem {
    /// A module replaced by `SingleModuleUpdate`, paired with the command's id
    /// string so both heap owners drop together on the main thread.
    Module((String, Box<dyn Sampleable>)),
    /// A patch update after it is applied (carrying everything it displaced:
    /// old patch, order ids, scope map, evicted profiler
    /// maps) or one superseded by a newer update before it was applied.
    PatchUpdate(Box<PatchUpdate>),
    /// A per-slot update husk carrying displaced modules back to main thread.
    SlotUpdate(Box<SlotUpdate>),
    /// The old patch swapped out by `ClearPatch`.
    Patch(Patch),
    /// The old processing-order id list taken by `ClearPatch`.
    OrderIds(Vec<String>),
    /// Live Link resources removed from the audio thread.
    Link(Box<LinkResources>),
    /// Profiler records map evicted by `swap_records` / `try_swap_shared`.
    ProfileMap(HashMap<String, ModuleProfileAccum>),
}

/// Capacity for the garbage queue (audio → main).
/// Generous to avoid blocking the audio thread if main thread is slow to drain.
pub(crate) const GARBAGE_QUEUE_CAPACITY: usize = 4096;
