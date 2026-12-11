//! A single-module param edit reaches the playing patch and the newest queued
//! patch under the ids each gives the module, and a patch update still
//! compiling when the edit is made applies it again where its params allow.

use super::tests::{
    cable_to, create_test_audio_state, module_spec, signal_spec, submit_filter_patch, submit_graph,
};
use super::*;
use crate::param_edits::ParamOp;
use crate::param_edits::tests::{ops, remap, set_value, sets};

fn graph(modules: Vec<modular_core::types::ModuleSpec>) -> PatchGraph {
    PatchGraph {
        modules,
        module_id_remaps: Some(vec![]),
        scopes: vec![],
        vu_meters: vec![],
    }
}

/// The update ids of the patches `ops` to `id` rebuilt the module for.
fn targets(state: &AudioState, id: &str, module_type: &str, ops: &[ParamOp]) -> Vec<u64> {
    state
        .rebuild_module(id, module_type, ops, 44_100.0)
        .unwrap()
        .into_iter()
        .map(|edited| edited.update_id)
        .collect()
}

fn eq_band() -> serde_json::Value {
    serde_json::json!({ "freq": 1.0, "gain": 0.0, "type": "peak" })
}

/// An `$eq` at `eq` with `bands` identical bands.
fn eq_spec(bands: usize) -> modular_core::types::ModuleSpec {
    module_spec(
        "eq",
        "$eq",
        serde_json::json!({ "input": 0.0, "sections": vec![eq_band(); bands] }),
    )
}

fn insert_eq_band() -> Vec<ParamOp> {
    ops(serde_json::json!([
        { "op": "insert", "path": ["sections", 1], "value": eq_band() },
    ]))
}

#[test]
fn an_edit_applies_over_the_params_each_patch_already_has() {
    let state = create_test_audio_state();
    let reader = |offset: f64, port: &str| serde_json::json!({ "input": cable_to("filter", port), "offset": offset });
    submit_filter_patch(
        &state,
        vec![module_spec("y", "$add", reader(1.0, "hp"))],
        1,
        QueuedTrigger::Immediate,
    );
    // The queued patch's code reads another output and moves the offset.
    submit_filter_patch(
        &state,
        vec![module_spec("y", "$add", reader(4.0, "bp"))],
        2,
        QueuedTrigger::NextBar,
    );
    let edit = ops(serde_json::json!([{ "op": "set", "path": ["offset"], "value": 2.0 }]));
    let rebuilt = state.rebuild_module("y", "$add", &edit, 44_100.0).unwrap();
    assert_eq!(
        rebuilt
            .iter()
            .map(|edited| (edited.update_id, edited.params.clone()))
            .collect::<Vec<_>>(),
        [(1, reader(2.0, "hp")), (2, reader(2.0, "bp"))]
    );
    assert_eq!(state.module_params(&["y".into()])["y"], reader(2.0, "hp"));
    let edit_state = state.patch_edits.lock();
    assert_eq!(edit_state.patches[1].modules["y"].1, reader(2.0, "bp"));
}

#[test]
fn an_edit_reaches_only_patches_that_have_its_module() {
    let state = create_test_audio_state();
    submit_filter_patch(&state, vec![], 1, QueuedTrigger::Immediate);
    let reader =
        |offset: f64| serde_json::json!({ "input": cable_to("filter", "lp"), "offset": offset });
    let queued = vec![module_spec("y", "$add", reader(1.0))];
    submit_filter_patch(&state, queued, 2, QueuedTrigger::NextBar);
    assert_eq!(targets(&state, "y", "$add", &sets(reader(2.0))), [2]);
}

#[test]
fn a_cancelled_queued_patch_takes_no_edit() {
    let state = create_test_audio_state();
    submit_graph(
        &state,
        vec![signal_spec("a", 1.0)],
        vec![],
        1,
        QueuedTrigger::Immediate,
    );
    submit_graph(
        &state,
        vec![signal_spec("a", 2.0)],
        vec![],
        2,
        QueuedTrigger::NextBar,
    );
    state.mark_queued_cancel();
    assert_eq!(targets(&state, "a", "$signal", &set_value(3.0)), [1]);
}

#[test]
fn a_stored_edit_follows_a_queued_patch_that_renames_its_module_once_it_plays() {
    let state = create_test_audio_state();
    submit_graph(
        &state,
        vec![signal_spec("a", 1.0), signal_spec("b", 1.0)],
        vec![],
        1,
        QueuedTrigger::Immediate,
    );
    // Queued patch 2 renames `a` to `c` and gives `a` to what was `b`.
    submit_graph(
        &state,
        vec![signal_spec("a", 1.0), signal_spec("c", 1.0)],
        vec![remap("a", "c"), remap("b", "a")],
        2,
        QueuedTrigger::NextBar,
    );
    // Take a stamp for a patch update that is still compiling, then edit `a`
    // while patch 2 waits for its bar.
    let stamp = state.begin_patch_update();
    state
        .edit_module("a".into(), "$signal".into(), set_value(3.0), 44_100.0)
        .unwrap();
    state.transport_meter.write_applied_update_id(2);

    let mut update = graph(vec![signal_spec("a", 1.0), signal_spec("c", 1.0)]);
    state.apply_param_edits(&mut update, stamp);
    let values: Vec<_> = update.modules.iter().map(|m| &m.params["value"]).collect();
    assert_eq!(values, [&serde_json::json!(1.0), &serde_json::json!(3.0)]);
}

#[test]
fn a_stored_edit_follows_only_the_renames_of_the_patch_that_plays() {
    let state = create_test_audio_state();
    submit_graph(
        &state,
        vec![signal_spec("a", 1.0)],
        vec![],
        1,
        QueuedTrigger::Immediate,
    );
    // Queued patch 2 renames `a` to `c` and never plays.
    submit_graph(
        &state,
        vec![signal_spec("c", 1.0)],
        vec![remap("a", "c")],
        2,
        QueuedTrigger::NextBar,
    );
    // Take a stamp for a patch update that is still compiling, then edit `a`.
    let stamp = state.begin_patch_update();
    state
        .edit_module("a".into(), "$signal".into(), set_value(4.0), 44_100.0)
        .unwrap();
    // Immediate patch 3 replaces queued patch 2 before it plays. Its renames,
    // like patch 2's, are from patch 1, so the edit to `a` must be applied
    // to `c` exactly once.
    submit_graph(
        &state,
        vec![signal_spec("c", 1.0)],
        vec![remap("a", "c")],
        3,
        QueuedTrigger::Immediate,
    );
    let mut update = graph(vec![signal_spec("c", 1.0)]);
    state.apply_param_edits(&mut update, stamp);
    assert_eq!(update.modules[0].params["value"], serde_json::json!(4.0));
}

#[test]
fn an_edit_the_queued_patch_cannot_take_still_reaches_the_playing_patch() {
    let state = create_test_audio_state();
    submit_graph(
        &state,
        vec![eq_spec(1)],
        vec![],
        1,
        QueuedTrigger::Immediate,
    );
    // The queued patch already has the most bands an `$eq` takes.
    submit_graph(&state, vec![eq_spec(8)], vec![], 2, QueuedTrigger::NextBar);
    assert_eq!(targets(&state, "eq", "$eq", &insert_eq_band()), [1]);
}

#[test]
fn a_patch_update_plays_when_an_edit_made_while_it_compiled_no_longer_fits() {
    let state = create_test_audio_state();
    submit_graph(
        &state,
        vec![eq_spec(7)],
        vec![],
        1,
        QueuedTrigger::Immediate,
    );
    // The user adds an eighth band in code and runs it; while it compiles, an
    // eighth band is added in the panel too.
    let stamp = state.begin_patch_update();
    state
        .edit_module("eq".into(), "$eq".into(), insert_eq_band(), 44_100.0)
        .unwrap();
    let mut update = graph(vec![eq_spec(8)]);
    state.apply_param_edits(&mut update, stamp);
    assert_eq!(update.modules[0].params, eq_spec(8).params);
    submit_graph(&state, update.modules, vec![], 2, QueuedTrigger::Immediate);
}

#[test]
fn an_edit_reaching_only_a_queued_patch_is_marked_queued() {
    let state = create_test_audio_state();
    submit_graph(&state, vec![], vec![], 1, QueuedTrigger::Immediate);
    submit_graph(&state, vec![eq_spec(1)], vec![], 2, QueuedTrigger::NextBar);
    let rebuilt = state
        .rebuild_module("eq", "$eq", &insert_eq_band(), 44_100.0)
        .unwrap();
    assert_eq!(rebuilt.len(), 1);
    assert_eq!(rebuilt[0].update_id, 2);
    assert!(rebuilt[0].queued);
}

#[test]
fn restarting_from_stopped_drops_pre_stop_patches_before_a_queued_patch_applies() {
    let state = create_test_audio_state();
    submit_graph(
        &state,
        vec![signal_spec("a", 1.0)],
        vec![],
        1,
        QueuedTrigger::Immediate,
    );
    state.transport_meter.write_applied_update_id(1);
    state.request_stop();
    // Restarting with a queued patch sends ClearPatch for the pre-stop patch,
    // so the pre-stop params must not be served while the new patch waits.
    submit_graph(
        &state,
        vec![signal_spec("a", 4.0)],
        vec![],
        2,
        QueuedTrigger::NextBar,
    );
    assert!(state.module_params(&["a".into()]).is_empty());
    state.transport_meter.write_applied_update_id(2);
    assert_eq!(
        state.module_params(&["a".into()])["a"]["value"],
        serde_json::json!(4.0)
    );
}
