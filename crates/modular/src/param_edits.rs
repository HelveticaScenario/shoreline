//! Orders single-module param edits against full patch updates.
//!
//! Every patch update and every edit takes a stamp from one counter when the
//! main process receives it, which is the order the user made them in. A patch
//! is built from source captured at its stamp, then compiled, so edits stamped
//! after it may reach the engine first; the patch takes their values in place
//! of its own. An edit never carries wiring: a module keeps the cables of
//! whichever patch it is built for, and takes only the edit's values.

use std::collections::HashMap;

use modular_core::types::{ModuleIdRemap, PatchGraph};
use serde_json::Value;

struct ParamEdit {
    stamp: u64,
    module_type: String,
    params: Value,
}

/// The stamp counter and the newest edit of each module, by module id.
#[derive(Default)]
pub(crate) struct ParamEdits {
    stamp: u64,
    edits: HashMap<String, ParamEdit>,
}

impl ParamEdits {
    /// The stamp of a patch update the user asks for now.
    pub(crate) fn begin_update(&mut self) -> u64 {
        self.stamp += 1;
        self.stamp
    }

    pub(crate) fn record(&mut self, module_id: String, module_type: String, params: Value) {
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

    /// Merge into each module of `graph` the newest edit stamped after
    /// `stamp`, then forget the edits `graph` already reflects. A module a
    /// remap renames takes the edits of the module it was; an edit only lands
    /// in a module of the same type. `None` means the patch reflects every
    /// edit.
    pub(crate) fn apply_newer(&mut self, graph: &mut PatchGraph, stamp: Option<u64>) {
        let stamp = stamp.unwrap_or(self.stamp);
        self.edits.retain(|_, edit| edit.stamp > stamp);
        if self.edits.is_empty() {
            return;
        }
        let remaps = graph.module_id_remaps.as_deref().unwrap_or_default();
        for module in &mut graph.modules {
            if let Some(edit) = predecessor(remaps, &module.id).and_then(|id| self.edits.get(id))
                && edit.module_type == module.module_type
            {
                module.params = merge(&edit.params, &module.params);
            }
        }
    }
}

/// The id `id` had before `remaps`, or `None` when `id` names a module that
/// replaced one renamed away.
pub(crate) fn predecessor<'a>(remaps: &'a [ModuleIdRemap], id: &'a str) -> Option<&'a str> {
    match remaps.iter().find(|remap| remap.to == id) {
        Some(remap) => Some(&remap.from),
        None if remaps.iter().any(|remap| remap.from == id) => None,
        None => Some(id),
    }
}

/// The id module `id` takes in a patch built with `remaps`, or `None` when
/// another module took its id.
pub(crate) fn successor<'a>(remaps: &'a [ModuleIdRemap], id: &'a str) -> Option<&'a str> {
    match remaps.iter().find(|remap| remap.from == id) {
        Some(remap) => Some(&remap.to),
        None if remaps.iter().any(|remap| remap.to == id) => None,
        None => Some(id),
    }
}

/// A module reference: a cable or a buffer, which name their module.
fn is_reference(value: &Value) -> bool {
    value.get("module").is_some_and(Value::is_string)
}

fn has_reference(value: &Value) -> bool {
    match value {
        Value::Object(map) => is_reference(value) || map.values().any(has_reference),
        Value::Array(items) => items.iter().any(has_reference),
        _ => false,
    }
}

/// `edit`'s values over `target`'s wiring: wherever either side holds a module
/// reference, `target` wins; everywhere else, `edit` does.
pub(crate) fn merge(edit: &Value, target: &Value) -> Value {
    if is_reference(edit) || is_reference(target) {
        return target.clone();
    }
    match (edit, target) {
        (Value::Object(edit_map), Value::Object(target_map)) => {
            let mut merged = serde_json::Map::new();
            for (key, edit_value) in edit_map {
                match target_map.get(key) {
                    Some(target_value) => {
                        merged.insert(key.clone(), merge(edit_value, target_value));
                    }
                    None if !has_reference(edit_value) => {
                        merged.insert(key.clone(), edit_value.clone());
                    }
                    None => {}
                }
            }
            for (key, target_value) in target_map {
                if !edit_map.contains_key(key) && has_reference(target_value) {
                    merged.insert(key.clone(), target_value.clone());
                }
            }
            Value::Object(merged)
        }
        (Value::Array(edit_items), Value::Array(target_items))
            if edit_items.len() == target_items.len() =>
        {
            edit_items
                .iter()
                .zip(target_items)
                .map(|(edit_item, target_item)| merge(edit_item, target_item))
                .collect()
        }
        _ if has_reference(edit) || has_reference(target) => target.clone(),
        _ => edit.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_core::types::ModuleSpec;
    use serde_json::json;

    fn cable(module: &str) -> Value {
        json!({ "type": "cable", "module": module, "port": "output", "lane": 0 })
    }

    fn module(id: &str, module_type: &str, params: Value) -> ModuleSpec {
        ModuleSpec {
            id: id.into(),
            module_type: module_type.into(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params,
        }
    }

    fn remap(from: &str, to: &str) -> ModuleIdRemap {
        ModuleIdRemap {
            from: from.into(),
            to: to.into(),
        }
    }

    fn graph(modules: Vec<ModuleSpec>, remaps: Vec<ModuleIdRemap>) -> PatchGraph {
        PatchGraph {
            modules,
            module_id_remaps: Some(remaps),
            scopes: Vec::new(),
            vu_meters: Vec::new(),
        }
    }

    fn params(graph: &PatchGraph) -> Vec<&Value> {
        graph.modules.iter().map(|m| &m.params).collect()
    }

    #[test]
    fn a_patch_takes_the_values_of_edits_made_after_it() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.7 }));
        let mut patch = graph(
            vec![
                module("s", "$signal", json!({ "value": 0.2 })),
                module("t", "$signal", json!({ "value": 0.3 })),
            ],
            vec![],
        );
        edits.apply_newer(&mut patch, Some(stamp));
        assert_eq!(
            params(&patch),
            [&json!({ "value": 0.7 }), &json!({ "value": 0.3 })]
        );
    }

    #[test]
    fn a_patch_asked_for_after_an_edit_keeps_its_own_values_and_retires_it() {
        let mut edits = ParamEdits::default();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.7 }));
        let stamp = edits.begin_update();
        let mut patch = graph(
            vec![module("s", "$signal", json!({ "value": 0.2 }))],
            vec![],
        );
        edits.apply_newer(&mut patch, Some(stamp));
        edits.apply_newer(&mut patch, Some(0));
        assert_eq!(params(&patch), [&json!({ "value": 0.2 })]);
    }

    #[test]
    fn a_patch_without_a_stamp_reflects_every_edit() {
        let mut edits = ParamEdits::default();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.7 }));
        let mut patch = graph(
            vec![module("s", "$signal", json!({ "value": 0.2 }))],
            vec![],
        );
        edits.apply_newer(&mut patch, None);
        edits.apply_newer(&mut patch, Some(0));
        assert_eq!(params(&patch), [&json!({ "value": 0.2 })]);
    }

    #[test]
    fn an_edit_follows_its_module_through_a_remap() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record("a".into(), "$signal".into(), json!({ "value": 0.7 }));
        edits.record("b".into(), "$signal".into(), json!({ "value": 0.9 }));
        let mut patch = graph(
            vec![
                module("b", "$signal", json!({ "value": 0.2 })),
                module("c", "$signal", json!({ "value": 0.3 })),
            ],
            vec![remap("a", "c"), remap("b", "d")],
        );
        edits.apply_newer(&mut patch, Some(stamp));
        assert_eq!(
            params(&patch),
            [&json!({ "value": 0.2 }), &json!({ "value": 0.7 })]
        );
    }

    #[test]
    fn an_edit_skips_a_module_of_another_type() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record("s".into(), "$signal".into(), json!({ "value": 0.7 }));
        let mut patch = graph(
            vec![module("s", "_smoothControl", json!({ "value": 0.2 }))],
            vec![],
        );
        edits.apply_newer(&mut patch, Some(stamp));
        assert_eq!(params(&patch), [&json!({ "value": 0.2 })]);
    }

    #[test]
    fn an_edit_keeps_the_patch_wiring() {
        let edit = json!({ "input": cable("osc1"), "gain": 0.7, "mod": cable("lfo") });
        let target = json!({ "input": cable("osc2"), "gain": 0.2, "mod": 1.0, "fm": cable("env") });
        assert_eq!(
            merge(&edit, &target),
            json!({ "input": cable("osc2"), "gain": 0.7, "mod": 1.0, "fm": cable("env") })
        );
    }

    #[test]
    fn an_edit_sets_values_beside_cables_inside_lists() {
        let edit = json!({ "bands": [{ "freq": 1.0, "gain": 0.5 }, { "freq": 2.0, "gain": 0.6 }] });
        let target = json!({ "bands": [{ "freq": cable("lfo"), "gain": 0.0 }, { "freq": 3.0, "gain": 0.0 }] });
        assert_eq!(
            merge(&edit, &target),
            json!({ "bands": [{ "freq": cable("lfo"), "gain": 0.5 }, { "freq": 2.0, "gain": 0.6 }] })
        );
    }

    #[test]
    fn an_edit_reshapes_a_list_only_where_no_cable_sits() {
        let edit = json!({ "notes": [1.0, 2.0, 3.0], "lanes": [1.0, 2.0] });
        let target = json!({ "notes": [1.0], "lanes": [cable("seq")] });
        assert_eq!(
            merge(&edit, &target),
            json!({ "notes": [1.0, 2.0, 3.0], "lanes": [cable("seq")] })
        );
    }

    #[test]
    fn remaps_resolve_both_ways() {
        let remaps = [remap("a", "c"), remap("b", "a")];
        assert_eq!(successor(&remaps, "a"), Some("c"));
        assert_eq!(successor(&remaps, "c"), None);
        assert_eq!(successor(&remaps, "x"), Some("x"));
        assert_eq!(predecessor(&remaps, "c"), Some("a"));
        assert_eq!(predecessor(&remaps, "b"), None);
        assert_eq!(predecessor(&remaps, "x"), Some("x"));
    }
}
