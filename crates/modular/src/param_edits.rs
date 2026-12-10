//! Single-module param edits that a full patch update must not undo.
//!
//! A patch is built from source captured when its run was submitted, then
//! compiled, so edits made in the meantime (a slider drag) reach the engine
//! first. Each edit is stamped in submission order; a patch submitted at stamp
//! `s` takes the newest params of every module edited after `s` in place of
//! its own.

use std::collections::HashMap;

use modular_core::types::PatchGraph;

struct ParamEdit {
    stamp: u64,
    module_type: String,
    params: serde_json::Value,
}

/// The newest edit of each module, by module id.
#[derive(Default)]
pub(crate) struct ParamEdits {
    stamp: u64,
    edits: HashMap<String, ParamEdit>,
}

impl ParamEdits {
    /// The stamp of the newest edit: a patch submitted now reflects every
    /// edit up to it.
    pub(crate) fn mark(&self) -> u64 {
        self.stamp
    }

    pub(crate) fn record(
        &mut self,
        module_id: String,
        module_type: String,
        params: serde_json::Value,
    ) {
        self.stamp += 1;
        self.edits.insert(
            module_id,
            ParamEdit {
                stamp: self.stamp,
                module_type,
                params,
            },
        );
    }

    /// Give each module of `graph` edited after `submitted` the params of its
    /// newest edit, then forget the edits `graph` already reflects. A module
    /// that a remap renames takes the edits of the module it was; an edit only
    /// carries over to a module of the same type. `None` means the patch
    /// reflects every edit.
    pub(crate) fn apply_newer(&mut self, graph: &mut PatchGraph, submitted: Option<u64>) {
        let submitted = submitted.unwrap_or(self.stamp);
        self.edits.retain(|_, edit| edit.stamp > submitted);
        if self.edits.is_empty() {
            return;
        }
        let remaps = graph.module_id_remaps.as_deref().unwrap_or_default();
        for module in &mut graph.modules {
            let previous_id = match remaps.iter().find(|remap| remap.to == module.id) {
                Some(remap) => remap.from.as_str(),
                // Renamed away, the id now names some other module.
                None if remaps.iter().any(|remap| remap.from == module.id) => continue,
                None => module.id.as_str(),
            };
            if let Some(edit) = self.edits.get(previous_id)
                && edit.module_type == module.module_type
            {
                module.params = edit.params.clone();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_core::types::{ModuleIdRemap, ModuleSpec};
    use serde_json::json;

    fn module(id: &str, module_type: &str, value: f64) -> ModuleSpec {
        ModuleSpec {
            id: id.into(),
            module_type: module_type.into(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!({ "value": value }),
        }
    }

    fn graph(modules: Vec<ModuleSpec>, remaps: &[(&str, &str)]) -> PatchGraph {
        PatchGraph {
            modules,
            module_id_remaps: Some(
                remaps
                    .iter()
                    .map(|(from, to)| ModuleIdRemap {
                        from: (*from).into(),
                        to: (*to).into(),
                    })
                    .collect(),
            ),
            scopes: Vec::new(),
            vu_meters: Vec::new(),
        }
    }

    fn values(graph: &PatchGraph) -> Vec<f64> {
        graph
            .modules
            .iter()
            .map(|m| m.params["value"].as_f64().unwrap())
            .collect()
    }

    #[test]
    fn an_edit_made_after_submission_survives_the_patch() {
        let mut edits = ParamEdits::default();
        let submitted = edits.mark();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.7 }));
        let mut patch = graph(
            vec![module("s", "$signal", 0.2), module("t", "$signal", 0.3)],
            &[],
        );
        edits.apply_newer(&mut patch, Some(submitted));
        assert_eq!(values(&patch), [0.7, 0.3]);
    }

    #[test]
    fn a_patch_submitted_after_an_edit_keeps_its_own_params_and_forgets_it() {
        let mut edits = ParamEdits::default();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.7 }));
        let mut patch = graph(vec![module("s", "$signal", 0.2)], &[]);
        edits.apply_newer(&mut patch, Some(edits.mark()));
        assert_eq!(values(&patch), [0.2]);
        edits.apply_newer(&mut patch, Some(0));
        assert_eq!(values(&patch), [0.2]);
    }

    #[test]
    fn only_the_newest_edit_of_a_module_counts() {
        let mut edits = ParamEdits::default();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.5 }));
        let submitted = edits.mark();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.7 }));
        let mut patch = graph(vec![module("s", "$signal", 0.5)], &[]);
        edits.apply_newer(&mut patch, Some(submitted));
        assert_eq!(values(&patch), [0.7]);
    }

    #[test]
    fn an_edit_follows_its_module_through_a_remap() {
        let mut edits = ParamEdits::default();
        edits.record("a".into(), "$signal".into(), json!({ "value": 0.7 }));
        edits.record("b".into(), "$signal".into(), json!({ "value": 0.9 }));
        let mut patch = graph(
            vec![module("b", "$signal", 0.2), module("c", "$signal", 0.3)],
            &[("a", "c"), ("b", "d")],
        );
        edits.apply_newer(&mut patch, Some(0));
        assert_eq!(values(&patch), [0.2, 0.7]);
    }

    #[test]
    fn an_edit_skips_a_module_of_another_type() {
        let mut edits = ParamEdits::default();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.7 }));
        let mut patch = graph(vec![module("s", "_smoothControl", 0.2)], &[]);
        edits.apply_newer(&mut patch, Some(0));
        assert_eq!(values(&patch), [0.2]);
    }

    #[test]
    fn a_patch_without_a_submission_stamp_reflects_every_edit() {
        let mut edits = ParamEdits::default();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.7 }));
        let mut patch = graph(vec![module("s", "$signal", 0.2)], &[]);
        edits.apply_newer(&mut patch, None);
        assert_eq!(values(&patch), [0.2]);
        edits.apply_newer(&mut patch, Some(0));
        assert_eq!(values(&patch), [0.2]);
    }
}
