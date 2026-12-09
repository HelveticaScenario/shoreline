//! Track gates a patch update closes, found from the patch graph on the main
//! thread so the audio thread can fade them shut ahead of a quantized swap.

use std::collections::HashMap;

use modular_core::types::ModuleSpec;
use serde_json::Value;

const TRACK_GATE: &str = "_trackGate";

/// Ids of the `_trackGate`s in `modules` whose gate is held low, as a constant
/// or a `$signal` holding one: the tracks this patch mutes.
pub(crate) fn gates_closed_by(modules: &[ModuleSpec]) -> Vec<String> {
    let by_id: HashMap<&str, &ModuleSpec> = modules.iter().map(|m| (m.id.as_str(), m)).collect();
    modules
        .iter()
        .filter(|m| m.module_type == TRACK_GATE && held_low(&m.params["gate"], &by_id))
        .map(|m| m.id.clone())
        .collect()
}

/// Whether a one-lane signal param holds below the gate's high threshold for
/// good: a constant, or a cable from a `$signal` holding one.
fn held_low(param: &Value, by_id: &HashMap<&str, &ModuleSpec>) -> bool {
    let lane = match param {
        Value::Array(lanes) if lanes.len() == 1 => &lanes[0],
        other => other,
    };
    if let Some(volts) = lane.as_f64() {
        return volts < 1.0;
    }
    if lane["type"] != "cable" {
        return false;
    }
    lane["module"]
        .as_str()
        .and_then(|id| by_id.get(id))
        .is_some_and(|source| {
            source.module_type == "$signal" && held_low(&source.params["value"], by_id)
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn spec(id: &str, module_type: &str, params: Value) -> ModuleSpec {
        ModuleSpec {
            id: id.into(),
            module_type: module_type.into(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params,
        }
    }

    fn track(sk: &str, mute: f64) -> [ModuleSpec; 2] {
        let cable =
            json!([{ "type": "cable", "module": format!("m_{sk}"), "port": "output", "lane": 0 }]);
        [
            spec(
                &format!("m_{sk}"),
                "$signal",
                json!({ "value": mute, "min": 0, "max": 5 }),
            ),
            spec(
                &format!("g_{sk}"),
                TRACK_GATE,
                json!({ "input": 1.0, "gate": cable }),
            ),
        ]
    }

    #[test]
    fn lists_the_gates_whose_signal_is_low() {
        let modules: Vec<ModuleSpec> = [track("a", 5.0), track("b", 0.0)].concat();
        assert_eq!(gates_closed_by(&modules), ["g_b"]);
    }

    #[test]
    fn a_constant_low_gate_is_closed() {
        let modules = vec![
            spec("g", TRACK_GATE, json!({ "input": 1.0, "gate": 0.0 })),
            spec("g2", TRACK_GATE, json!({ "input": 1.0, "gate": [5.0] })),
        ];
        assert_eq!(gates_closed_by(&modules), ["g"]);
    }

    #[test]
    fn a_gate_driven_by_a_moving_signal_is_left_alone() {
        let lfo = json!([{ "type": "cable", "module": "lfo", "port": "output", "lane": 0 }]);
        let modules = vec![
            spec("lfo", "$sine", json!({ "freq": 0.0 })),
            spec("g", TRACK_GATE, json!({ "input": 1.0, "gate": lfo })),
        ];
        assert!(gates_closed_by(&modules).is_empty());
    }
}
