//! A main-thread engine state wired to the audio processor its commands
//! reach, rendering as the audio callback does, for the slot update tests.

use std::collections::HashMap;
use std::ops::Range;

use modular_core::types::{ModuleSpec, PatchGraph, PatchSlotSpec, SlotKind};
use serde_json::{Value, json};

use super::slot_outcomes::SlotOutcome;
use super::slot_routing::PatchCommit;
use super::*;

pub(super) const SR: f32 = 44_100.0;
pub(super) const BLOCK: usize = 64;
/// At 240 BPM in 4/4 a beat lasts 11 025 samples and a bar 44 100.
pub(super) const BEAT: usize = 11_025;
pub(super) const BAR: usize = 4 * BEAT;

pub(super) struct Rig {
    pub(super) state: AudioState,
    pub(super) processor: AudioProcessor,
    next_update_id: u64,
    /// Samples rendered so far.
    pub(super) rendered: usize,
    /// Outcomes the audio thread reported, taken as it reports them so no
    /// main-thread drain consumes them first.
    reported: Vec<SlotOutcome>,
}

/// `$gain` module `{slot}/gain` playing `input` at unity level.
pub(super) fn gain(slot: &str, input: f64) -> ModuleSpec {
    gain_at(slot, input, 5.0)
}

pub(super) fn gain_at(slot: &str, input: f64, level: f64) -> ModuleSpec {
    module_spec(
        &format!("{slot}/gain"),
        "$gain",
        json!({ "input": input, "level": level }),
    )
}

fn module_spec(id: &str, module_type: &str, params: Value) -> ModuleSpec {
    ModuleSpec {
        id: id.to_string(),
        module_type: module_type.to_string(),
        id_is_explicit: None,
        skip_state_transfer: None,
        params,
    }
}

/// A patch of one track slot per module, each slot named after the part of
/// its module's id before the `/`, and ROOT_CLOCK, owned by no slot.
pub(super) fn slotted(modules: Vec<ModuleSpec>) -> PatchGraph {
    let slots = modules
        .iter()
        .map(|module| {
            let name = module.id.split('/').next().unwrap_or_default();
            PatchSlotSpec {
                id: format!("track:{name}"),
                kind: SlotKind::Track,
                name: Some(name.to_string()),
                module_ids: vec![module.id.clone()],
                hard_deps: vec![],
                symbolic_deps: vec![],
            }
        })
        .collect();
    let mut modules = modules;
    modules.push(module_spec(
        "ROOT_CLOCK",
        "_clock",
        json!({ "tempo": 240.0, "numerator": 4, "denominator": 4 }),
    ));
    modules.push(module_spec(
        "ROOT_OUTPUT",
        "$signal",
        json!({ "value": 0.0 }),
    ));
    PatchGraph {
        modules,
        slots: Some(slots),
        control_groups: Some(vec![]),
        ..Default::default()
    }
}

impl Rig {
    pub(super) fn new() -> Self {
        let (cmd_tx, cmd_rx, err_tx, err_rx, garb_tx, garb_rx) = create_audio_channels();
        let midi = Arc::new(MidiInputManager::new());
        let state = AudioState::new_with_channels(cmd_tx, err_rx, garb_rx, SR, 2, midi, BLOCK);
        let processor =
            AudioProcessor::new(cmd_rx, err_tx, garb_tx, state.get_shared_state(), SR, BLOCK);
        Self {
            state,
            processor,
            next_update_id: 0,
            rendered: 0,
            reported: Vec::new(),
        }
    }

    /// Commit `graph` as a run waiting on `trigger`, and let the audio
    /// thread take its commands.
    pub(super) fn run(&mut self, graph: PatchGraph, trigger: QueuedTrigger) -> (u64, PatchCommit) {
        self.run_with(graph, CommitTiming::on(trigger))
    }

    pub(super) fn run_with(
        &mut self,
        graph: PatchGraph,
        timing: CommitTiming,
    ) -> (u64, PatchCommit) {
        self.next_update_id += 1;
        let update_id = self.next_update_id;
        let prepared = self
            .state
            .prepare_patch(PatchSubmission {
                graph,
                sample_rate: SR,
                update_id,
                wav_data: HashMap::new(),
                drawing_data: HashMap::new(),
                transport_meta: None,
            })
            .map_err(|e| e.message)
            .expect("the patch prepares");
        let commit = self
            .state
            .commit_prepared_patch(prepared, timing)
            .map_err(|e| e.message)
            .expect("the patch commits");
        self.on_audio_thread(|processor| processor.process_commands());
        (update_id, commit)
    }

    /// Run `f` as the audio thread, where the allocation detector, when
    /// compiled in, flags any allocation, then settle the outcomes it
    /// reported on the main thread as a drain settles them.
    pub(super) fn on_audio_thread<R>(&mut self, f: impl FnOnce(&mut AudioProcessor) -> R) -> R {
        let result = {
            #[cfg(feature = "alloc-detector")]
            let _scope = crate::alloc_detector::AudioThreadScope::enter();
            f(&mut self.processor)
        };
        let outcomes = self.state.slot_outcomes.drain();
        self.reported.extend_from_slice(&outcomes);
        let mut edits = self.state.patch_edits.lock();
        self.state.settle_slot_outcomes(&mut edits, outcomes);
        result
    }

    /// Render `frames` samples as the audio callback does, calling `observe`
    /// with each range rendered and the sample count it starts at.
    pub(super) fn render(
        &mut self,
        frames: usize,
        mut observe: impl FnMut(&AudioProcessor, Range<usize>, usize),
    ) {
        let mut rendered = self.rendered;
        self.on_audio_thread(|p| {
            p.process_commands();
            if p.block_pos >= BLOCK {
                for module in p.patch.sampleables.values() {
                    module.start_block();
                }
                p.block_pos = 0;
            }
            if p.queued_update.is_none() {
                p.eager_fill_clock(p.block_pos, BLOCK.min(p.block_pos + frames), 0);
            }
            let mut written = 0;
            while written < frames {
                if p.block_pos >= BLOCK {
                    for module in p.patch.sampleables.values() {
                        module.start_block();
                    }
                    p.block_pos = 0;
                    if p.queued_update.is_none() {
                        p.eager_fill_clock(0, BLOCK.min(frames - written), written);
                    }
                }
                let scan_end = BLOCK.min(p.block_pos + (frames - written));
                let due = p.find_swaps(scan_end, written);
                modular_core::types::set_block_render_ceiling(due.end);
                let range = p.block_pos..due.end;
                if !range.is_empty() && !p.is_stopped() {
                    p.process_all_modules_to(due.end);
                    observe(p, range.clone(), rendered);
                }
                written += range.len();
                rendered += range.len();
                p.block_pos = due.end;
                let eager_end = BLOCK.min(p.block_pos + (frames - written));
                p.apply_due_swaps(&due, written, eager_end);
            }
        });
        self.rendered = rendered;
    }

    /// The value module `id` plays at the last rendered sample.
    pub(super) fn value(&self, id: &str) -> f32 {
        let slot = self.processor.block_pos.saturating_sub(1);
        self.processor.patch.sampleables[id].get_value_at("output", 0, slot)
    }

    /// The outcomes the audio thread reported since the last call.
    pub(super) fn outcomes(&mut self) -> Vec<SlotOutcome> {
        std::mem::take(&mut self.reported)
    }

    /// Send an edit setting module `id`'s `key` to `value`, as a slider does.
    /// Returns whether it reached any patch or slot run.
    pub(super) fn edit(&mut self, id: &str, module_type: &str, key: &str, value: f64) -> bool {
        let ops = vec![crate::param_edits::ParamOp::Set {
            path: vec![crate::param_edits::PathKey::Key(key.to_string())],
            value: json!(value),
        }];
        let rebuilt = self
            .state
            .edit_module(id.to_string(), module_type.to_string(), ops, SR)
            .expect("the edit builds");
        let reached = !rebuilt.is_empty();
        for edited in rebuilt {
            self.state
                .send_module_update(edited.id, edited.module, edited.update_id);
        }
        self.on_audio_thread(|processor| processor.process_commands());
        reached
    }

    /// The playing patch's stored params of module `id`.
    pub(super) fn stored(&self, id: &str) -> Option<Value> {
        self.state.module_params(&[id.to_string()]).remove(id)
    }
}
