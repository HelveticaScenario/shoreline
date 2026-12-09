//! A kit's hits play the lanes of their symbols in `$cycle`.

use std::collections::HashMap;

use modular_core::patch::Patch;
use serde_json::{Value, json};

mod common;
use common::*;

/// `source` as `.kit(symbols)` sends it: every word replaced by the lane of
/// its symbol.
fn kit_payload(source: &str, symbols: &[&str]) -> Value {
    fn resolve(value: &mut Value, symbols: &[&str]) {
        match value {
            Value::Object(map) => {
                if let Some(Value::String(word)) = map.get("Word") {
                    let lane = symbols.iter().position(|s| s == word).expect("a symbol");
                    *value = json!({ "Kit": lane });
                    return;
                }
                for child in map.values_mut() {
                    resolve(child, symbols);
                }
            }
            Value::Array(items) => items.iter_mut().for_each(|c| resolve(c, symbols)),
            _ => {}
        }
    }
    let mut pattern = mini_payload(source);
    resolve(&mut pattern, symbols);
    json!({
        "__kind": "KitPattern",
        "pattern": pattern,
        "symbols": symbols,
        "argument_spans": [],
    })
}

fn kit_patch(source: &str, symbols: &[&str]) -> Patch {
    let graph = make_graph(vec![
        (
            "ROOT_CLOCK",
            "_clock",
            json!({ "tempo": 2400.0, "numerator": 4, "denominator": 4 }),
        ),
        (
            "seq",
            "$cycle",
            json!({ "pattern": kit_payload(source, symbols) }),
        ),
    ]);
    from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new()).expect("from_graph failed")
}

/// Per lane, the sixteenth (of one 4800-sample bar) each trigger rises on and
/// the velocity it plays at; and the most any lane's CV strays from 0.
fn hits(patch: &Patch, lanes: usize) -> (Vec<Vec<(usize, f32)>>, f32) {
    let module = patch.sampleables.get("seq").unwrap();
    let mut hits = vec![Vec::new(); lanes];
    let mut high = vec![false; lanes];
    let mut cv: f32 = 0.0;
    for frame in 0..4790 {
        process_frame(patch);
        for lane in 0..lanes {
            let hi = module.get_value_at("trig", lane, 0) > 2.5;
            if hi && !high[lane] {
                hits[lane].push((
                    (frame + 150) / 300,
                    module.get_value_at("velocity", lane, 0),
                ));
            }
            high[lane] = hi;
            cv = cv.max(module.get_value_at("cv", lane, 0).abs());
        }
    }
    (hits, cv)
}

#[test]
fn each_hit_plays_its_symbols_lane() {
    // Sixteenths: bd on 0 and 8, sd on 4 and 12, ch on every other step.
    let patch = kit_patch("[bd ~ ch ~ sd'2 ~ ch ~]*2, ch*8", &["bd", "sd", "ch"]);
    let (hits, cv) = hits(&patch, 3);
    assert_eq!(hits[0], [(0, 5.0), (8, 5.0)]);
    assert_eq!(hits[1], [(4, 2.0), (12, 2.0)]);
    let ch: Vec<usize> = hits[2].iter().map(|&(step, _)| step).collect();
    assert_eq!(ch, [0, 2, 4, 6, 8, 10, 12, 14]);
    assert_eq!(cv, 0.0, "a kit has no pitch");
}

#[test]
fn a_kit_plays_one_lane_per_symbol_even_when_some_never_hit() {
    let patch = kit_patch("bd", &["bd", "sd", "ch", "oh"]);
    let module = patch.sampleables.get("seq").unwrap();
    assert_eq!(module.port_lanes("gate"), 4);
}
