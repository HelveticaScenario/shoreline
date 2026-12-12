//! `$cycle` live notes: a grid key held down sounds on a lane over the
//! pattern until it comes up, a new note taking a free lane first and the
//! oldest live note's last.

use std::collections::HashMap;

use modular_runtime::patch::Patch;
use modular_runtime::types::{LiveNote, Message, ModuleSpec, PatchGraph};
use serde_json::{Value, json};

fn from_graph(
    graph: &PatchGraph,
    sample_rate: f32,
    block_size: usize,
    _wavs: &HashMap<String, std::sync::Arc<modular_runtime::WavData>>,
) -> Result<Patch, String> {
    let mut deserializers = std::collections::HashMap::new();
    modular_mod_core::install_params_deserializers(&mut deserializers);
    let mut constructors = std::collections::HashMap::new();
    modular_mod_core::install_constructors(&mut constructors);
    let layouts = modular_runtime::stereo_layouts_from_schemas(modular_mod_core::schemas());
    let mut patch = Patch::new();
    let mut modules = Vec::new();
    for spec in &graph.modules {
        let cached =
            deserializers[&spec.module_type](spec.params.clone()).map_err(|e| format!("{e:?}"))?;
        modules.push((
            spec.id.clone(),
            spec.module_type.clone(),
            modular_runtime::DeserializedParams {
                params: cached.params,
                lane_count: cached.lane_count,
                f64_inputs: false,
                channels: 1,
            },
            modular_runtime::ProcessingMode::Block,
        ));
    }
    patch.insert_modules_with(modules, sample_rate, block_size, &constructors, &layouts)?;
    patch.connect_all();
    Ok(patch)
}

const SAMPLE_RATE: f32 = 48000.0;

fn mini(source: &str) -> Value {
    let parsed = modular_mod_core::seq::seq_value::ParsedPatternPayload::parse_for_test(source);
    serde_json::to_value(&parsed).expect("payload should serialize")
}

fn cycle_patch(pattern: Value, lanes: Option<u64>) -> Patch {
    cycle_patch_at(pattern, lanes, 48000.0)
}

fn cycle_patch_at(pattern: Value, lanes: Option<u64>, tempo: f64) -> Patch {
    cycle_patch_with(pattern, lanes, tempo, None)
}

fn cycle_patch_with(
    pattern: Value,
    lanes: Option<u64>,
    tempo: f64,
    ribbon: Option<(f64, f64)>,
) -> Patch {
    let mut params = serde_json::Map::new();
    if let Some((offset, length)) = ribbon {
        params.insert("ribbon".to_string(), json!([offset, length]));
    }
    params.insert("pattern".to_string(), pattern);
    if let Some(lane) = lanes {
        params.insert("lanes".to_string(), json!(lane));
    }
    let graph = PatchGraph {
        modules: [
            (
                "ROOT_CLOCK",
                "_clock",
                json!({ "tempo": tempo, "numerator": 4, "denominator": 4 }),
            ),
            ("seq", "$cycle", Value::Object(params)),
        ]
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
    };
    from_graph(&graph, SAMPLE_RATE, 1, &HashMap::new()).expect("from_graph failed")
}

fn process_frame(patch: &Patch) {
    for module in patch.sampleables.values() {
        module.start_block();
    }
    for module in patch.sampleables.values() {
        module.ensure_processed();
    }
}

fn seq_val(patch: &Patch, port: &str, lane: usize) -> f32 {
    patch
        .sampleables
        .get("seq")
        .unwrap()
        .get_value_at(port, lane, 0)
}

fn live(patch: &Patch, key: u8, on: bool) {
    patch
        .sampleables
        .get("seq")
        .unwrap()
        .handle_message(&Message::LiveNote(LiveNote {
            key,
            kit: false,
            on,
        }))
        .unwrap();
}

/// `(cv, gate, trig)` of each lane after `n` more frames.
fn after(patch: &Patch, lanes: usize, n: usize) -> Vec<(f32, bool, bool)> {
    for _ in 0..n {
        process_frame(patch);
    }
    (0..lanes)
        .map(|lane| {
            (
                seq_val(patch, "cv", lane),
                seq_val(patch, "gate", lane) > 2.5,
                seq_val(patch, "trig", lane) > 2.5,
            )
        })
        .collect()
}

#[test]
fn a_live_note_sounds_over_the_pattern_until_let_go() {
    let patch = cycle_patch(mini("c3"), None);
    // Past the pattern note's trigger, within its cycle of 240 samples.
    assert_eq!(after(&patch, 1, 30)[0], (-1.0, true, false));
    live(&patch, 72, true);
    let [(cv, _, trig)] = after(&patch, 1, 1)[..] else {
        unreachable!()
    };
    assert_eq!((cv, trig), (1.0, true), "the note starts with a trigger");
    assert_eq!(after(&patch, 1, 40)[0], (1.0, true, false));
    assert_eq!(
        seq_val(&patch, "velocity", 0),
        5.0,
        "it plays at the groove's velocity"
    );
    live(&patch, 72, false);
    assert_eq!(after(&patch, 1, 1)[0].0, -1.0, "the pattern plays again");
}

#[test]
fn a_live_note_takes_a_free_lane_and_steals_the_oldest() {
    let patch = cycle_patch(mini("~"), Some(2));
    after(&patch, 2, 4);
    live(&patch, 60, true);
    live(&patch, 64, true);
    let lanes = after(&patch, 2, 40);
    assert_eq!((lanes[0].0, lanes[1].0), (0.0, 4.0 / 12.0));
    live(&patch, 67, true);
    let lanes = after(&patch, 2, 40);
    assert_eq!((lanes[0].0, lanes[1].0), (7.0 / 12.0, 4.0 / 12.0));
    live(&patch, 60, false);
    assert!(
        after(&patch, 2, 1)[0].1,
        "the stolen note's key lets go of nothing"
    );
    live(&patch, 67, false);
    live(&patch, 64, false);
    let lanes = after(&patch, 2, 1);
    assert!(!lanes[0].1 && !lanes[1].1);
    assert_eq!(
        lanes[0].0,
        7.0 / 12.0,
        "a lane holds the pitch it let go of"
    );
}
