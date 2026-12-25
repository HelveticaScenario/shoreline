//! Track gates a patch update closes, found from the patch graph on the main
//! thread so the audio thread can fade them shut ahead of a quantized swap.

use std::collections::HashMap;

use modular_core::types::ModuleSpec;
use serde_json::Value;

pub(crate) const TRACK_GATE: &str = "_trackGate";

/// A track gate a queued update closes.
pub(crate) struct ClosingGate {
    /// The gate's id in the queued patch.
    pub gate: String,
    /// The `$signal` holding it shut, which the mixer can flip while the
    /// update waits; `None` when a constant does.
    pub held_by: Option<String>,
    /// Set once the mixer reopens `held_by` in the queued patch. Kept in the
    /// list rather than removed, so the audio thread never frees its ids.
    pub released: bool,
}

/// The `_trackGate`s in `modules` whose gate is held low, by a constant or a
/// `$signal` holding one: the tracks this patch mutes.
pub(crate) fn gates_closed_by(modules: &[ModuleSpec]) -> Vec<ClosingGate> {
    let by_id: HashMap<&str, &ModuleSpec> = modules.iter().map(|m| (m.id.as_str(), m)).collect();
    modules
        .iter()
        .filter(|m| m.module_type == TRACK_GATE)
        .filter_map(|m| {
            let held_by = holder(&m.params["gate"], &by_id)?;
            Some(ClosingGate {
                gate: m.id.clone(),
                held_by,
                released: false,
            })
        })
        .collect()
}

/// What holds a one-lane signal param below the gate's high threshold for
/// good: `Some(None)` for a constant, `Some(Some(id))` for a cable from the
/// `$signal` `id` holding one, `None` when nothing does.
fn holder(param: &Value, by_id: &HashMap<&str, &ModuleSpec>) -> Option<Option<String>> {
    let low = |value: &Value| value.as_f64().is_some_and(|volts| volts < 1.0);
    let lane = one_lane(param);
    if lane.is_number() {
        return low(lane).then_some(None);
    }
    let id = lane["module"]
        .as_str()
        .filter(|_| lane["type"] == "cable")?;
    let source = by_id.get(id)?;
    (source.module_type == "$signal" && low(one_lane(&source.params["value"])))
        .then(|| Some(id.to_string()))
}

fn one_lane(param: &Value) -> &Value {
    match param {
        Value::Array(lanes) if lanes.len() == 1 => &lanes[0],
        other => other,
    }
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
        let closing = gates_closed_by(&modules);
        assert_eq!(closing.len(), 1);
        assert_eq!(closing[0].gate, "g_b");
        assert_eq!(closing[0].held_by.as_deref(), Some("m_b"));
    }

    #[test]
    fn a_constant_low_gate_is_closed() {
        let modules = vec![
            spec("g", TRACK_GATE, json!({ "input": 1.0, "gate": 0.0 })),
            spec("g2", TRACK_GATE, json!({ "input": 1.0, "gate": [5.0] })),
        ];
        let closing = gates_closed_by(&modules);
        assert_eq!(closing.len(), 1);
        assert_eq!(closing[0].gate, "g");
        assert_eq!(closing[0].held_by, None);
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
