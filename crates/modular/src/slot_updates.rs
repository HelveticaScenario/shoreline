//! Per-slot updates built on the main thread: a slot whose modules keep the
//! playing patch's wiring swaps in alone, without a full patch update.

use std::collections::HashMap;
use std::sync::Arc;

use super::{AudioState, ModuleLiveState, ModuleStateMeta};
use crate::commands::{GraphCommand, QueuedTrigger, SlotUpdate};

/// Structural signature of a module's params JSON used to decide whether an
/// isolated per-slot audio-thread swap can reuse the playing patch's Tarjan
/// SCC mode, polyphony lane count, bounds settlement, and resource tables.
/// Any change to cable objects, array lengths, object key sets, value kinds, or
/// bounds/resource-affecting keys produces a different signature and triggers a
/// safe fallback to full `apply_patch`.
#[derive(PartialEq)]
enum WiringShape {
    Null,
    Bool,
    Number,
    String,
    Exact(serde_json::Value),
    Array(Vec<WiringShape>),
    Object(std::collections::BTreeMap<String, WiringShape>),
}

const STRUCTURAL_PARAM_KEYS: &[&str] = &[
    "min", "max", "mode", "voices", "lanes", "channels", "wav", "drawing", "sample", "file",
    "path", "range",
];

fn param_wiring_signature(val: &serde_json::Value) -> WiringShape {
    match val {
        serde_json::Value::Null => WiringShape::Null,
        serde_json::Value::Bool(_) => WiringShape::Bool,
        serde_json::Value::Number(_) => WiringShape::Number,
        serde_json::Value::String(_) => WiringShape::String,
        serde_json::Value::Array(items) => {
            WiringShape::Array(items.iter().map(param_wiring_signature).collect())
        }
        serde_json::Value::Object(map) => {
            if map.contains_key("module") {
                return WiringShape::Exact(val.clone());
            }
            let mut entries = std::collections::BTreeMap::new();
            for (k, v) in map {
                let shape = if STRUCTURAL_PARAM_KEYS.contains(&k.as_str()) {
                    WiringShape::Exact(v.clone())
                } else {
                    param_wiring_signature(v)
                };
                entries.insert(k.clone(), shape);
            }
            WiringShape::Object(entries)
        }
    }
}

impl AudioState {
    /// Try to apply an isolated per-slot update on the audio thread without a
    /// full patch swap. Returns `Ok(true)` when `slot_id` exists in the playing
    /// patch with an identical `(id, module_type)` module set, invariant cable
    /// wiring / polyphony / bounds-affecting params, and every module rebuilds
    /// under the playing patch's settlement; returns `Ok(false)` when the caller
    /// should fall back to a full `apply_patch`. Main thread only.
    pub(crate) fn try_apply_slot_update(
        &self,
        slot_id: &str,
        modules: &[modular_core::types::ModuleSpec],
        sample_rate: f32,
        wav_data: &HashMap<String, Arc<modular_core::types::WavData>>,
        trigger: QueuedTrigger,
        at_bar: Option<f64>,
    ) -> std::result::Result<bool, String> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return Ok(false);
        }
        // Only take the isolated per-slot path when no full patch swap is
        // already queued ahead of it, preserving strict update ordering.
        if state.patches.len() > 1 {
            return Ok(false);
        }
        let playing = &state.patches[0];
        let Some(ref structure) = playing.structure else {
            return Ok(false);
        };
        let Some(slot_spec) = structure.slots.iter().find(|s| s.id == slot_id) else {
            return Ok(false);
        };
        if slot_spec.module_ids.is_empty() || slot_spec.module_ids.len() != modules.len() {
            return Ok(false);
        }
        // ROOT_CLOCK swaps only with a full update, which refills it for the
        // rest of the block and carries its tempo to the transport meter and Link.
        if slot_spec
            .module_ids
            .contains(&*modular_core::types::ROOT_CLOCK_ID)
        {
            return Ok(false);
        }
        // A strip's mute module holds the gate the playing mixer gives it.
        let mut settled_modules = modules.to_vec();
        if let Some(ref mixer) = structure.mixer {
            crate::mixer_gates::set_mute_values(
                &crate::mixer_gates::mute_values(mixer),
                &mut settled_modules,
            );
        }
        let modules = settled_modules.as_slice();

        let is_immediate = matches!(trigger, QueuedTrigger::Immediate) && at_bar.is_none();
        let state_builders = modular_core::dsp::get_module_state_builders();
        let owned: std::collections::HashSet<&str> =
            slot_spec.module_ids.iter().map(String::as_str).collect();
        let mut seen: std::collections::HashSet<&str> =
            std::collections::HashSet::with_capacity(modules.len());
        let constructors = modular_core::dsp::get_constructors();
        struct BuiltSlotModule {
            id: String,
            module: Box<dyn modular_core::types::Sampleable>,
            params: serde_json::Value,
            skip_transfer: bool,
        }
        struct BuiltSlotState {
            id: String,
            live: Box<dyn ModuleLiveState>,
            meta: Box<dyn ModuleStateMeta>,
        }
        let mut built: Vec<BuiltSlotModule> = Vec::with_capacity(modules.len());
        let mut state_updates: Vec<BuiltSlotState> = Vec::new();

        for spec in modules {
            if !owned.contains(spec.id.as_str()) || !seen.insert(spec.id.as_str()) {
                return Ok(false);
            }
            let Some((existing_type, existing_params)) = playing.modules.get(&spec.id) else {
                return Ok(false);
            };
            if existing_type != &spec.module_type {
                return Ok(false);
            }
            // Reject any cable rewiring, lane-count change, or structural param
            // change (bounds/resources/voices) so Tarjan SCC, bounds, channels,
            // and connected outputs re-settle via a full patch swap.
            if param_wiring_signature(existing_params) != param_wiring_signature(&spec.params) {
                return Ok(false);
            }
            // Lanes can follow a param's contents rather than its shape (a
            // pattern that starts playing chords), and the playing patch
            // settled every consumer for the old count.
            let lane_count = |params: &serde_json::Value| {
                crate::params_cache::deserialize_params(&spec.module_type, params.clone(), false)
                    .map(|deserialized| deserialized.lane_count)
                    .ok()
            };
            if lane_count(existing_params) != lane_count(&spec.params) {
                return Ok(false);
            }
            if let Some(builder) = state_builders.get(&spec.module_type) {
                // Quantized stateful modules need update_id-tied pending
                // metadata promotion; fall back to full apply_patch.
                if !is_immediate {
                    return Ok(false);
                }
                if let Some((live, meta)) = builder(&spec.params) {
                    state_updates.push(BuiltSlotState {
                        id: spec.id.clone(),
                        live,
                        meta,
                    });
                }
            }
            let Some(constructor) = constructors.get(spec.module_type.as_str()) else {
                return Ok(false);
            };
            let Ok(module) = self.build_rebuilt(
                constructor,
                &playing.settlement,
                &spec.id,
                &spec.module_type,
                spec.params.clone(),
                sample_rate,
            ) else {
                return Ok(false);
            };
            playing.settlement.settle_rebuilt(&spec.id, module.as_ref());
            module.prepare_resources(wav_data);
            let skip_transfer = spec.skip_state_transfer == Some(true);
            built.push(BuiltSlotModule {
                id: spec.id.clone(),
                module,
                params: spec.params.clone(),
                skip_transfer,
            });
        }

        let base_update_id = playing.update_id;
        let playing_mut = &mut state.patches[0];
        let mut slot_modules = Vec::with_capacity(built.len());
        for item in built {
            // Only overwrite main-thread stored params for immediate swaps;
            // quantized slot swaps may still be cancelled before firing.
            if is_immediate && let Some((_, stored_params)) = playing_mut.modules.get_mut(&item.id)
            {
                *stored_params = item.params;
            }
            slot_modules.push((item.id, item.module, item.skip_transfer));
        }

        if is_immediate && !state_updates.is_empty() {
            let mut states = self.module_states.lock();
            let mut meta = self.module_state_meta.lock();
            meta.promote_if_applied(&mut states, self.transport_meter.read_applied_update_id());
            for item in state_updates {
                states.entry(item.id.clone()).or_insert(item.live);
                meta.live.insert(item.id, item.meta);
            }
        }

        let cmd = GraphCommand::QueuedSlotUpdate {
            update: Box::new(SlotUpdate {
                slot_id: slot_id.to_string(),
                base_update_id,
                modules: slot_modules,
                at_bar,
            }),
            trigger,
        };
        drop(state);
        self.send_command(cmd)
            .map_err(|e| format!("Failed to send slot update: {e}"))?;
        Ok(true)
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
#[path = "slot_updates_tests.rs"]
mod tests;
