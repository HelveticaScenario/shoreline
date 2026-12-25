//! Keeps single-module param edits in the order the user made them relative
//! to full patch updates.
//!
//! Patch updates and edits share one counter: each takes the next number, its
//! stamp, when the main process receives it. A patch is compiled from the
//! source as it was at its stamp, so an edit made while the patch compiles can
//! reach the engine first. When the patch arrives, every edit with a later
//! stamp is applied again on top of the patch's params.
//!
//! An edit is a list of set, insert and remove operations on paths into one
//! module's params. Everything an edit does not name stays as the patch has
//! it. An edit can never add or retarget a cable, but removing a list item or
//! object key can drop one; only a patch update connects cables.

use std::collections::HashMap;

use modular_core::types::{ModuleIdRemap, PatchGraph};
use serde::Deserialize;
use serde_json::Value;

/// One step into a module's params: a list index or an object key.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(untagged)]
pub(crate) enum PathKey {
    Index(usize),
    Key(String),
}

/// An edit to the value at `path` in a module's params. Ops are built only
/// through [`ParamOp::parse_edit`], which refuses any op that adds or
/// retargets a cable.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "camelCase")]
pub(crate) enum ParamOp {
    /// Put `value` at `path`: an object key, added if missing, or an
    /// existing list item.
    Set { path: Vec<PathKey>, value: Value },
    /// Insert `value` into the list that holds `path`'s last step, at that
    /// index; an index equal to the list's length appends.
    Insert { path: Vec<PathKey>, value: Value },
    /// Remove the list item or object key at `path`.
    Remove { path: Vec<PathKey> },
}

impl ParamOp {
    /// Parse an edit's operations, rejecting an empty path and any op that
    /// would add or retarget a cable.
    pub(crate) fn parse_edit(ops: Value) -> Result<Vec<ParamOp>, String> {
        let ops: Vec<ParamOp> =
            serde_json::from_value(ops).map_err(|e| format!("Invalid param edit: {e}"))?;
        for op in &ops {
            let connects_cable = match op {
                ParamOp::Set { path, value } => {
                    has_reference(value)
                        || (path.last() == Some(&PathKey::Key("module".into()))
                            && value.is_string())
                }
                ParamOp::Insert { value, .. } => has_reference(value),
                ParamOp::Remove { .. } => false,
            };
            if connects_cable {
                return Err("A param edit cannot connect a cable; update the patch instead".into());
            }
            if op.path().is_empty() {
                return Err("A param edit needs a path".into());
            }
        }
        Ok(ops)
    }

    fn path(&self) -> &[PathKey] {
        match self {
            ParamOp::Set { path, .. } | ParamOp::Insert { path, .. } | ParamOp::Remove { path } => {
                path
            }
        }
    }

    /// Apply this op to `params`. Returns false, changing nothing, when `path`
    /// does not exist in `params` or leads into a cable.
    pub(crate) fn apply(&self, params: &mut Value) -> bool {
        let Some((last, parent)) = self.path().split_last() else {
            return false;
        };
        let Some(container) = parent.iter().try_fold(params, |value, key| {
            if is_reference(value) {
                return None;
            }
            match key {
                PathKey::Index(index) => value.get_mut(*index),
                PathKey::Key(key) => value.get_mut(key.as_str()),
            }
        }) else {
            return false;
        };
        if is_reference(container) {
            return false;
        }
        match (self, container, last) {
            (ParamOp::Set { value, .. }, Value::Object(map), PathKey::Key(key)) => {
                map.insert(key.clone(), value.clone());
                true
            }
            (ParamOp::Set { value, .. }, Value::Array(items), PathKey::Index(index))
                if *index < items.len() =>
            {
                items[*index] = value.clone();
                true
            }
            (ParamOp::Insert { value, .. }, Value::Array(items), PathKey::Index(index))
                if *index <= items.len() =>
            {
                items.insert(*index, value.clone());
                true
            }
            (ParamOp::Remove { .. }, Value::Array(items), PathKey::Index(index))
                if *index < items.len() =>
            {
                items.remove(*index);
                true
            }
            (ParamOp::Remove { .. }, Value::Object(map), PathKey::Key(key)) => {
                map.remove(key).is_some()
            }
            _ => false,
        }
    }
}

/// A cable or a buffer: an object that names a module.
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

/// Apply `ops` in order to a copy of `params`. `None` when no op applied.
pub(crate) fn applied<'a>(
    params: &Value,
    ops: impl IntoIterator<Item = &'a ParamOp>,
) -> Option<Value> {
    let mut edited = params.clone();
    let mut any = false;
    for op in ops {
        any |= op.apply(&mut edited);
    }
    any.then_some(edited)
}

struct ModuleEdits {
    module_type: String,
    /// In stamp order.
    ops: Vec<(u64, ParamOp)>,
}

/// The stamp counter, and the edits that a patch update stamped earlier must
/// apply again when it arrives, keyed by module id.
#[derive(Default)]
pub(crate) struct ParamEdits {
    stamp: u64,
    edits: HashMap<String, ModuleEdits>,
}

impl ParamEdits {
    /// Take the next stamp for a patch update whose source is being read now;
    /// edits stamped later are applied over it when it arrives.
    pub(crate) fn begin_update(&mut self) -> u64 {
        self.next_stamp()
    }

    /// Take the next stamp for an edit made now.
    pub(crate) fn next_stamp(&mut self) -> u64 {
        self.stamp += 1;
        self.stamp
    }

    /// The stamp last taken; every edit recorded later is stamped after it.
    pub(crate) fn stamp(&self) -> u64 {
        self.stamp
    }

    /// Each module's edits stamped after `stamp`: its id in the playing
    /// patch, its type, and the ops in stamp order.
    pub(crate) fn newer_than(
        &self,
        stamp: u64,
    ) -> impl Iterator<Item = (&str, &str, Vec<ParamOp>)> {
        self.edits.iter().filter_map(move |(id, edits)| {
            let ops: Vec<ParamOp> = edits
                .ops
                .iter()
                .filter(|(op_stamp, _)| *op_stamp > stamp)
                .map(|(_, op)| op.clone())
                .collect();
            (!ops.is_empty()).then_some((id.as_str(), edits.module_type.as_str(), ops))
        })
    }

    /// Store `ops`, an edit to module `module_id` (its id in the playing
    /// patch), under a new stamp until a patch update stamped later arrives.
    /// Earlier edits to the id are dropped if its module type changed, and a
    /// set replaces an earlier set of the same path.
    pub(crate) fn record(&mut self, module_id: String, module_type: String, ops: Vec<ParamOp>) {
        if ops.is_empty() {
            return;
        }
        let stamp = self.next_stamp();
        let edits = self.edits.entry(module_id).or_insert_with(|| ModuleEdits {
            module_type: module_type.clone(),
            ops: Vec::new(),
        });
        if edits.module_type != module_type {
            edits.module_type = module_type;
            edits.ops.clear();
        }
        for op in ops {
            // A drag sets the same paths again and again. Keep only the newest
            // set of each path, unless an insert or remove since then may have
            // moved what the path points at.
            if let ParamOp::Set { path, .. } = &op {
                let since_shift = edits
                    .ops
                    .iter()
                    .rposition(|(_, op)| !matches!(op, ParamOp::Set { .. }))
                    .map_or(0, |shift| shift + 1);
                if let Some(earlier) = edits.ops[since_shift..]
                    .iter()
                    .position(|(_, earlier)| earlier.path() == path.as_slice())
                {
                    edits.ops.remove(since_shift + earlier);
                }
            }
            edits.ops.push((stamp, op));
        }
    }

    /// Re-key stored edits to the ids of the patch that just took over, whose
    /// renames are `remaps`. An edit is dropped when its id now belongs to a
    /// different module.
    pub(crate) fn follow(&mut self, remaps: &[ModuleIdRemap]) {
        if remaps.is_empty() {
            return;
        }
        self.edits = std::mem::take(&mut self.edits)
            .into_iter()
            .filter_map(|(id, edits)| Some((successor(remaps, &id)?.to_owned(), edits)))
            .collect();
    }

    /// Forget edits stamped at or before `stamp`, since the patch's source
    /// already includes them, then apply the rest over the matching module of
    /// `graph`. An edit follows its module through `graph`'s id renames and
    /// skips a module of another type. A module keeps the patch's own params
    /// when `accepts(module_type, edited_params)` is false, so an edit that no
    /// longer fits the patch never stops it from playing.
    pub(crate) fn apply_newer(
        &mut self,
        graph: &mut PatchGraph,
        stamp: u64,
        accepts: impl Fn(&str, &Value) -> bool,
    ) {
        self.edits.retain(|_, edits| {
            edits.ops.retain(|(op_stamp, _)| *op_stamp > stamp);
            !edits.ops.is_empty()
        });
        let remaps = graph.module_id_remaps.as_deref().unwrap_or_default();
        for (id, edits) in &self.edits {
            if let Some(id) = successor(remaps, id)
                && let Some(module) = graph.modules.iter_mut().find(|m| m.id == id)
                && edits.module_type == module.module_type
                && let Some(edited) = applied(&module.params, edits.ops.iter().map(|(_, op)| op))
                && accepts(&module.module_type, &edited)
            {
                module.params = edited;
            }
        }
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

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use modular_core::types::ModuleSpec;
    use serde_json::json;

    /// A `set` operation for every top-level param of `params` that holds no
    /// cable.
    pub(crate) fn sets(params: Value) -> Vec<ParamOp> {
        let Value::Object(map) = params else {
            panic!("params must be an object");
        };
        map.into_iter()
            .filter(|(_, value)| !has_reference(value))
            .map(|(key, value)| ParamOp::Set {
                path: vec![PathKey::Key(key)],
                value,
            })
            .collect()
    }

    fn cable(module: &str) -> Value {
        json!({ "type": "cable", "module": module, "port": "output", "lane": 0 })
    }

    pub(crate) fn ops(value: Value) -> Vec<ParamOp> {
        ParamOp::parse_edit(value).unwrap()
    }

    pub(crate) fn set_value(value: f64) -> Vec<ParamOp> {
        ops(json!([{ "op": "set", "path": ["value"], "value": value }]))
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

    pub(crate) fn remap(from: &str, to: &str) -> ModuleIdRemap {
        ModuleIdRemap {
            from: from.into(),
            to: to.into(),
        }
    }

    fn graph(modules: Vec<ModuleSpec>, remaps: Vec<ModuleIdRemap>) -> PatchGraph {
        PatchGraph {
            modules,
            module_id_remaps: Some(remaps),
            ..Default::default()
        }
    }

    fn params(graph: &PatchGraph) -> Vec<&Value> {
        graph.modules.iter().map(|m| &m.params).collect()
    }

    #[test]
    fn an_edit_touches_only_its_path_and_keeps_every_cable() {
        let mut params = json!({
            "input": cable("osc"),
            "sections": [[
                { "freq": cable("lfo"), "gain": 0.0 },
                { "freq": 2.0, "gain": 0.0 },
            ]],
        });
        let edit = ops(json!([
            { "op": "set", "path": ["sections", 0, 0, "gain"], "value": 0.5 },
            { "op": "insert", "path": ["sections", 0, 1], "value": { "freq": 1.0, "gain": 0.2 } },
            { "op": "remove", "path": ["sections", 0, 2] },
        ]));
        for op in &edit {
            assert!(op.apply(&mut params));
        }
        assert_eq!(
            params,
            json!({
                "input": cable("osc"),
                "sections": [[
                    { "freq": cable("lfo"), "gain": 0.5 },
                    { "freq": 1.0, "gain": 0.2 },
                ]],
            })
        );
    }

    #[test]
    fn an_edit_with_no_place_in_the_params_changes_nothing() {
        let mut params = json!({ "sections": [[{ "gain": 0.0 }]] });
        let before = params.clone();
        for op in ops(json!([
            { "op": "set", "path": ["sections", 0, 3, "gain"], "value": 0.5 },
            { "op": "insert", "path": ["sections", 0, 5], "value": 1.0 },
            { "op": "remove", "path": ["sections", 2] },
            { "op": "set", "path": ["missing", "gain"], "value": 0.5 },
        ])) {
            assert!(!op.apply(&mut params));
        }
        assert_eq!(params, before);
    }

    #[test]
    fn an_edit_cannot_connect_a_cable() {
        assert!(
            ParamOp::parse_edit(json!([{ "op": "set", "path": ["input"], "value": cable("osc") }]))
                .is_err()
        );
        assert!(
            ParamOp::parse_edit(
                json!([{ "op": "insert", "path": ["list", 0], "value": { "freq": cable("lfo") } }])
            )
            .is_err()
        );
        assert!(
            ParamOp::parse_edit(
                json!([{ "op": "set", "path": ["input", "module"], "value": "x" }])
            )
            .is_err()
        );
        assert!(ParamOp::parse_edit(json!([{ "op": "set", "path": [], "value": 1.0 }])).is_err());
    }

    #[test]
    fn an_edit_cannot_step_into_a_cable() {
        let mut params = json!({ "input": cable("osc") });
        let before = params.clone();
        let rewire = ops(json!([{ "op": "set", "path": ["input", "port"], "value": "lp" }]));
        assert!(!rewire[0].apply(&mut params));
        let remove = ops(json!([{ "op": "remove", "path": ["input", "port"] }]));
        assert!(!remove[0].apply(&mut params));
        assert_eq!(params, before);
    }

    #[test]
    fn recording_an_empty_edit_leaves_stamp_and_edits_alone() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record("s".into(), "$signal".into(), set_value(0.7));
        let before_stamp = edits.stamp;
        edits.record("s".into(), "_smoothControl".into(), vec![]);
        assert_eq!(edits.stamp, before_stamp);
        let mut patch = graph(
            vec![module("s", "$signal", json!({ "value": 0.2 }))],
            vec![],
        );
        edits.apply_newer(&mut patch, stamp, |_, _| true);
        assert_eq!(params(&patch), [&json!({ "value": 0.7 })]);
    }

    #[test]
    fn a_patch_takes_the_edits_made_after_it() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record("s".into(), "$signal".into(), set_value(0.7));
        let mut patch = graph(
            vec![
                module("s", "$signal", json!({ "value": 0.2, "max": 5 })),
                module("t", "$signal", json!({ "value": 0.3 })),
            ],
            vec![],
        );
        edits.apply_newer(&mut patch, stamp, |_, _| true);
        assert_eq!(
            params(&patch),
            [&json!({ "value": 0.7, "max": 5 }), &json!({ "value": 0.3 })]
        );
    }

    #[test]
    fn a_patch_keeps_its_own_values_where_a_later_edit_names_nothing() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record(
            "eq".into(),
            "$eq".into(),
            ops(json!([{ "op": "set", "path": ["sections", 0, 0, "gain"], "value": 0.8 }])),
        );
        // The patch's code changed the second section's gain.
        let mut patch = graph(
            vec![module(
                "eq",
                "$eq",
                json!({ "sections": [[{ "gain": 0.0 }, { "gain": 3.0 }]] }),
            )],
            vec![],
        );
        edits.apply_newer(&mut patch, stamp, |_, _| true);
        assert_eq!(
            params(&patch),
            [&json!({ "sections": [[{ "gain": 0.8 }, { "gain": 3.0 }]] })]
        );
    }

    #[test]
    fn a_patch_stamped_after_an_edit_drops_it() {
        let mut edits = ParamEdits::default();
        edits.record("s".into(), "$signal".into(), set_value(0.7));
        let stamp = edits.begin_update();
        let mut patch = graph(
            vec![module("s", "$signal", json!({ "value": 0.2 }))],
            vec![],
        );
        edits.apply_newer(&mut patch, stamp, |_, _| true);
        edits.apply_newer(&mut patch, 0, |_, _| true);
        assert_eq!(params(&patch), [&json!({ "value": 0.2 })]);
    }

    #[test]
    fn edits_apply_in_order_and_a_drag_keeps_only_its_newest_value() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        let set_gain =
            |gain: f64| ops(json!([{ "op": "set", "path": ["list", 0], "value": gain }]));
        edits.record("m".into(), "$eq".into(), set_gain(1.0));
        edits.record("m".into(), "$eq".into(), set_gain(2.0));
        edits.record(
            "m".into(),
            "$eq".into(),
            ops(json!([{ "op": "insert", "path": ["list", 0], "value": 9.0 }])),
        );
        assert_eq!(edits.edits["m"].ops.len(), 2);
        let mut patch = graph(vec![module("m", "$eq", json!({ "list": [0.0] }))], vec![]);
        edits.apply_newer(&mut patch, stamp, |_, _| true);
        assert_eq!(params(&patch), [&json!({ "list": [9.0, 2.0] })]);
    }

    #[test]
    fn a_drag_of_several_paths_keeps_only_each_newest_value() {
        let mut edits = ParamEdits::default();
        let point = |freq: f64, gain: f64| {
            ops(json!([
                { "op": "set", "path": ["freq"], "value": freq },
                { "op": "set", "path": ["gain"], "value": gain },
            ]))
        };
        for frame in 0..100 {
            edits.record("m".into(), "$eq".into(), point(frame.into(), 1.0));
        }
        assert_eq!(edits.edits["m"].ops.len(), 2);
        let stamp = 0;
        let mut patch = graph(
            vec![module("m", "$eq", json!({ "freq": 0.0, "gain": 0.0 }))],
            vec![],
        );
        edits.apply_newer(&mut patch, stamp, |_, _| true);
        assert_eq!(params(&patch), [&json!({ "freq": 99.0, "gain": 1.0 })]);
    }

    #[test]
    fn edits_follow_the_patch_that_takes_over() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record("a".into(), "$signal".into(), set_value(0.7));
        edits.record("b".into(), "$signal".into(), set_value(0.9));
        // A queued patch renamed `a` to `c` and gave `a` to what was `b`.
        edits.follow(&[remap("a", "c"), remap("b", "a")]);
        let mut patch = graph(
            vec![
                module("a", "$signal", json!({ "value": 0.2 })),
                module("c", "$signal", json!({ "value": 0.3 })),
            ],
            vec![],
        );
        edits.apply_newer(&mut patch, stamp, |_, _| true);
        assert_eq!(
            params(&patch),
            [&json!({ "value": 0.9 }), &json!({ "value": 0.7 })]
        );
    }

    #[test]
    fn an_edit_follows_its_module_through_a_remap() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record("a".into(), "$signal".into(), set_value(0.7));
        edits.record("b".into(), "$signal".into(), set_value(0.9));
        let mut patch = graph(
            vec![
                module("b", "$signal", json!({ "value": 0.2 })),
                module("c", "$signal", json!({ "value": 0.3 })),
            ],
            vec![remap("a", "c"), remap("b", "d")],
        );
        edits.apply_newer(&mut patch, stamp, |_, _| true);
        assert_eq!(
            params(&patch),
            [&json!({ "value": 0.2 }), &json!({ "value": 0.7 })]
        );
    }

    #[test]
    fn an_edit_skips_a_module_of_another_type() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record("s".into(), "$signal".into(), set_value(0.7));
        let mut patch = graph(
            vec![module("s", "_smoothControl", json!({ "value": 0.2 }))],
            vec![],
        );
        edits.apply_newer(&mut patch, stamp, |_, _| true);
        assert_eq!(params(&patch), [&json!({ "value": 0.2 })]);
    }

    #[test]
    fn a_module_keeps_its_patch_params_when_the_edited_params_are_refused() {
        let mut edits = ParamEdits::default();
        let stamp = edits.begin_update();
        edits.record("s".into(), "$signal".into(), set_value(0.7));
        edits.record("t".into(), "$signal".into(), set_value(0.9));
        let mut patch = graph(
            vec![
                module("s", "$signal", json!({ "value": 0.2 })),
                module("t", "$signal", json!({ "value": 0.3 })),
            ],
            vec![],
        );
        edits.apply_newer(&mut patch, stamp, |_, params| params["value"] != json!(0.7));
        assert_eq!(
            params(&patch),
            [&json!({ "value": 0.2 }), &json!({ "value": 0.9 })]
        );
    }

    #[test]
    fn a_rename_gives_a_module_its_new_id() {
        let remaps = [remap("a", "c"), remap("b", "a")];
        assert_eq!(successor(&remaps, "a"), Some("c"));
        assert_eq!(successor(&remaps, "c"), None);
        assert_eq!(successor(&remaps, "x"), Some("x"));
    }
}
