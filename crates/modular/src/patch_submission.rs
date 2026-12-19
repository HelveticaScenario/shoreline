//! Turning a patch graph from the DSL into a submission for the engine.

use modular_core::PatchGraph;
use modular_core::types::ROOT_CLOCK_ID;

use crate::audio::PatchSubmission;
use crate::commands::{QueuedTrigger, TransportMeta};
use crate::{Synthesizer, midi};

impl Synthesizer {
    pub(crate) fn strip_tempo_set(patch: &mut PatchGraph) -> bool {
        // `tempoSet` is a DSL-only flag, not a real Clock param (serde would
        // reject the unknown field). Strip it before `apply_param_edits`
        // validates any edited params against `$clock`.
        patch
            .modules
            .iter_mut()
            .find(|m| m.id == *ROOT_CLOCK_ID)
            .and_then(|root_clock| root_clock.params.as_object_mut())
            .and_then(|obj| obj.remove("tempoSet"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    }

    pub(crate) fn extract_transport_meta(
        patch: &PatchGraph,
        tempo_set: bool,
    ) -> Option<TransportMeta> {
        let root_clock = patch.modules.iter().find(|m| m.id == *ROOT_CLOCK_ID)?;
        let bpm = root_clock
            .params
            .get("tempo")
            .and_then(|v| v.as_f64())
            .unwrap_or(120.0);
        let numerator = root_clock
            .params
            .get("numerator")
            .and_then(|v| v.as_u64())
            .unwrap_or(4) as u32;
        let denominator = root_clock
            .params
            .get("denominator")
            .and_then(|v| v.as_u64())
            .unwrap_or(4) as u32;
        Some(TransportMeta {
            tempo: bpm,
            numerator,
            denominator,
            tempo_set,
        })
    }

    pub(crate) fn normalize_commit_timing(
        &self,
        trigger: Option<QueuedTrigger>,
        reset_clock: Option<bool>,
        at_bar: Option<f64>,
    ) -> (QueuedTrigger, bool, Option<f64>) {
        let reset_clock = reset_clock.unwrap_or(false);
        let trigger = trigger.unwrap_or(QueuedTrigger::Immediate);
        // `at_bar` applies only when a multiplayer session clock is active;
        // stripping it otherwise ensures `SettledPatch::immediate` and Link
        // `NextBar` quantization never misclassify a stray value.
        let at_bar = if self.session_clock_config.is_some() {
            at_bar.filter(|b| b.is_finite())
        } else {
            None
        };
        let trigger = if reset_clock && at_bar.is_none() && self.link_enabled {
            QueuedTrigger::NextBar
        } else {
            trigger
        };
        (trigger, reset_clock, at_bar)
    }

    /// `patch` with every edit stamped after `stamp` applied, under a new
    /// update id, with what the engine needs to build it, applying at once.
    /// ROOT_CLOCK's tempo and time signature ride along to apply time, so a
    /// queued update changes tempo only when its patch swaps in.
    pub(crate) fn submission(&mut self, mut patch: PatchGraph, stamp: f64) -> PatchSubmission {
        let tempo_set = Self::strip_tempo_set(&mut patch);
        self.state.apply_param_edits(&mut patch, stamp as u64);
        self.state.apply_mixer_edits(&mut patch, stamp as u64);
        self.next_update_id += 1;
        let transport_meta = Self::extract_transport_meta(&patch, tempo_set);
        PatchSubmission {
            graph: patch,
            sample_rate: self.streams.sample_rate as f32,
            trigger: QueuedTrigger::Immediate,
            update_id: self.next_update_id,
            wav_data: self.wav_cache.lock().snapshot(),
            drawing_data: self.drawing_cache.lock().snapshot(),
            transport_meta,
            reset_clock: false,
            at_bar: None,
        }
    }

    /// The MIDI devices `patch` listens to, and whether it listens to all.
    pub(crate) fn wanted_midi_devices(
        patch: &PatchGraph,
    ) -> (std::collections::HashSet<String>, bool) {
        midi::wanted_devices(patch.modules.iter().map(|module| {
            (
                module.module_type.as_str(),
                module.params.get("device").and_then(|v| v.as_str()),
            )
        }))
    }
}
