use std::collections::HashMap;

use modular_core::types::{ModuleSpec, PatchGraph};
use serde_json::{Value, json};

use super::{ReconcileOptions, reconcile};

fn graph(modules: Vec<(&str, &str, Value)>) -> PatchGraph {
    PatchGraph {
        modules: modules
            .into_iter()
            .map(|(id, module_type, params)| ModuleSpec {
                id: id.to_string(),
                module_type: module_type.to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params,
            })
            .collect(),
        module_id_remaps: None,
        scopes: vec![],
        vu_meters: vec![],
    }
}

fn options(match_threshold: f64, ambiguity_margin: f64) -> ReconcileOptions {
    ReconcileOptions {
        match_threshold,
        ambiguity_margin,
        debug_log: false,
    }
}

fn remap(
    desired: &PatchGraph,
    current: &PatchGraph,
    opts: ReconcileOptions,
) -> HashMap<String, String> {
    reconcile(desired, Some(current), &opts)
        .into_iter()
        .collect()
}

fn pairs(list: &[(&str, &str)]) -> HashMap<String, String> {
    list.iter()
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .collect()
}

fn cable(module: &str) -> Value {
    json!({ "module": module, "port": "output", "type": "cable" })
}

fn buffer_ref(module: &str, frame_count: u32) -> Value {
    json!({
        "type": "buffer_ref",
        "module": module,
        "port": "buffer",
        "lanes": 1,
        "frameCount": frame_count,
    })
}

#[test]
fn nothing_playing_means_no_remaps() {
    let desired = graph(vec![("sine-1", "sine", json!({ "freq": 440 }))]);
    assert!(reconcile(&desired, None, &ReconcileOptions::default()).is_empty());
}

#[test]
fn matches_by_params_when_ids_differ() {
    let current = graph(vec![("a", "sine", json!({ "freq": 440, "phase": 0 }))]);
    let desired = graph(vec![("b", "sine", json!({ "freq": 440, "phase": 0 }))]);
    assert_eq!(
        remap(&desired, &current, options(0.9, 0.05)),
        pairs(&[("a", "b")])
    );
}

#[test]
fn integer_and_float_params_compare_equal() {
    let current = graph(vec![("a", "sine", json!({ "freq": 440.0 }))]);
    let desired = graph(vec![("b", "sine", json!({ "freq": 440 }))]);
    assert_eq!(
        remap(&desired, &current, options(0.99, 0.05)),
        pairs(&[("a", "b")])
    );
}

#[test]
fn does_not_match_across_module_types() {
    let current = graph(vec![("a", "sine", json!({ "freq": 440 }))]);
    let desired = graph(vec![("b", "noise", json!({ "freq": 440 }))]);
    assert!(remap(&desired, &current, options(0.1, 0.05)).is_empty());
}

#[test]
fn ambiguity_guard_rejects_ties() {
    let current = graph(vec![
        ("a", "sine", json!({ "freq": 440 })),
        ("b", "sine", json!({ "freq": 440 })),
    ]);
    let desired = graph(vec![("x", "sine", json!({ "freq": 440 }))]);
    assert!(remap(&desired, &current, options(0.5, 0.01)).is_empty());
}

#[test]
fn returns_multiple_remaps_when_confident() {
    let current = graph(vec![
        ("a", "sine", json!({ "freq": 110 })),
        ("b", "sine", json!({ "freq": 220 })),
    ]);
    let desired = graph(vec![
        ("x", "sine", json!({ "freq": 110 })),
        ("y", "sine", json!({ "freq": 220 })),
    ]);
    assert_eq!(
        remap(&desired, &current, options(0.9, 0.05)),
        pairs(&[("a", "x"), ("b", "y")])
    );
}

#[test]
fn downstream_usage_disambiguates_identical_params() {
    let current = graph(vec![
        ("a", "sine", json!({ "freq": 440 })),
        ("b", "sine", json!({ "freq": 440 })),
        ("filter-1", "filter", json!({ "input": cable("a") })),
    ]);
    let desired = graph(vec![
        ("x", "sine", json!({ "freq": 440 })),
        ("y", "sine", json!({ "freq": 440 })),
        ("filter-1", "filter", json!({ "input": cable("x") })),
    ]);
    assert_eq!(
        remap(&desired, &current, options(0.8, 0.05)),
        pairs(&[("a", "x"), ("b", "y")])
    );
}

#[test]
fn an_explicit_id_anchors_and_a_generated_one_does_not() {
    // `lead` keeps its id, so it pairs with itself even with new params.
    // `sine-1` is generated: it pairs by params with the module now `sine-2`.
    let current = graph(vec![
        ("lead", "sine", json!({ "freq": 100 })),
        ("sine-1", "sine", json!({ "freq": 880 })),
    ]);
    let desired = graph(vec![
        ("lead", "sine", json!({ "freq": 5000 })),
        ("sine-1", "sine", json!({ "freq": 20 })),
        ("sine-2", "sine", json!({ "freq": 880 })),
    ]);
    assert_eq!(
        remap(&desired, &current, options(0.65, 0.05)),
        pairs(&[("sine-1", "sine-2")])
    );
}

#[test]
fn remaps_every_module_of_a_300_module_shuffled_graph() {
    const N: usize = 150;
    let perm = |i: usize| (i * 73) % N;

    let mut desired = Vec::new();
    for i in 0..N {
        desired.push((
            format!("s{i}"),
            "sine",
            json!({ "freq": (i + 1) * 1000, "tag": format!("sine-{i}") }),
        ));
    }
    for i in 0..N {
        desired.push((
            format!("g{i}"),
            "gain",
            json!({ "gain": i, "input": cable(&format!("s{i}")), "tag": format!("gain-{i}") }),
        ));
    }
    let mut current = Vec::new();
    for i in 0..N {
        let p = perm(i);
        current.push((
            format!("a{i}"),
            "sine",
            json!({ "freq": (p + 1) * 1000, "tag": format!("sine-{p}") }),
        ));
    }
    for i in 0..N {
        let p = perm(i);
        current.push((
            format!("ga{i}"),
            "gain",
            json!({ "gain": p, "input": cable(&format!("a{i}")), "tag": format!("gain-{p}") }),
        ));
    }
    let to_graph = |modules: &[(String, &str, Value)]| {
        graph(
            modules
                .iter()
                .map(|(id, t, p)| (id.as_str(), *t, p.clone()))
                .collect(),
        )
    };

    let found = remap(&to_graph(&desired), &to_graph(&current), options(0.95, 0.1));

    let mut expected = HashMap::new();
    for i in 0..N {
        expected.insert(format!("a{i}"), format!("s{}", perm(i)));
        expected.insert(format!("ga{i}"), format!("g{}", perm(i)));
    }
    assert_eq!(found, expected);
}

#[test]
fn matches_modules_connected_by_buffer_ref_when_ids_differ() {
    let current = graph(vec![
        ("buf-1", "$buffer", json!({ "input": 0.0, "length": 0.5 })),
        (
            "delay-1",
            "$delayRead",
            json!({ "buffer": buffer_ref("buf-1", 24000), "time": 0.1 }),
        ),
    ]);
    let desired = graph(vec![
        ("buf-2", "$buffer", json!({ "input": 0.0, "length": 0.5 })),
        (
            "delay-2",
            "$delayRead",
            json!({ "buffer": buffer_ref("buf-2", 24000), "time": 0.1 }),
        ),
    ]);
    let found = remap(&desired, &current, options(0.8, 0.05));
    assert_eq!(found["buf-1"], "buf-2");
    assert_eq!(found["delay-1"], "delay-2");
}

#[test]
fn buffer_ref_downstream_usage_disambiguates_identical_buffers() {
    let current = graph(vec![
        ("buf-a", "$buffer", json!({ "input": 0.0, "length": 0.5 })),
        ("buf-b", "$buffer", json!({ "input": 0.0, "length": 0.5 })),
        (
            "delay-1",
            "$delayRead",
            json!({ "buffer": buffer_ref("buf-a", 24000), "time": 0.1 }),
        ),
    ]);
    let desired = graph(vec![
        ("buf-x", "$buffer", json!({ "input": 0.0, "length": 0.5 })),
        ("buf-y", "$buffer", json!({ "input": 0.0, "length": 0.5 })),
        (
            "delay-2",
            "$delayRead",
            json!({ "buffer": buffer_ref("buf-x", 24000), "time": 0.1 }),
        ),
    ]);
    let found = remap(&desired, &current, options(0.8, 0.05));
    assert_eq!(found["buf-a"], "buf-x");
    assert_eq!(found["buf-b"], "buf-y");
}

#[test]
fn buffer_refs_of_different_lengths_pair_with_their_own_length() {
    let current = graph(vec![
        (
            "buf-short",
            "$buffer",
            json!({ "input": 0.0, "length": 0.1 }),
        ),
        (
            "buf-long",
            "$buffer",
            json!({ "input": 0.0, "length": 2.0 }),
        ),
        (
            "dr-1",
            "$delayRead",
            json!({ "buffer": buffer_ref("buf-short", 4800), "time": 0.05 }),
        ),
        (
            "dr-2",
            "$delayRead",
            json!({ "buffer": buffer_ref("buf-long", 96000), "time": 1.0 }),
        ),
    ]);
    let desired = graph(vec![
        ("buf-s", "$buffer", json!({ "input": 0.0, "length": 0.1 })),
        ("buf-l", "$buffer", json!({ "input": 0.0, "length": 2.0 })),
        (
            "dr-a",
            "$delayRead",
            json!({ "buffer": buffer_ref("buf-s", 4800), "time": 0.05 }),
        ),
        (
            "dr-b",
            "$delayRead",
            json!({ "buffer": buffer_ref("buf-l", 96000), "time": 1.0 }),
        ),
    ]);
    let found = remap(&desired, &current, options(0.8, 0.05));
    assert_eq!(found["buf-short"], "buf-s");
    assert_eq!(found["buf-long"], "buf-l");
    assert_eq!(found["dr-1"], "dr-a");
    assert_eq!(found["dr-2"], "dr-b");
}

#[test]
fn the_first_copy_of_a_duplicated_module_keeps_its_state() {
    // Both copies match the playing module equally well; one carries it over.
    let current = graph(vec![
        ("$sine-1", "$sine", json!({ "freq": 0.75 })),
        ("$sine-2", "$sine", json!({ "freq": -3.0 })),
    ]);
    let desired = graph(vec![
        ("$sine-1", "$sine", json!({ "freq": 0.75 })),
        ("$sine-2", "$sine", json!({ "freq": 0.75 })),
        ("$sine-3", "$sine", json!({ "freq": -3.0 })),
    ]);
    assert_eq!(
        remap(&desired, &current, options(0.65, 0.05)),
        pairs(&[("$sine-2", "$sine-3")])
    );
}
