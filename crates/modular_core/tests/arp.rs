//! `$arp` stepped by a `$cycle`, whose `gate` also drives `indexGate` as the
//! DSL patches it.

use serde_json::{Value, json};

mod common;
use common::*;

const E: f32 = 4.0 / 12.0;
const G: f32 = 7.0 / 12.0;
/// Samples in each step of the pattern: a beat at 120 BPM.
const STEP: usize = 24_000;

fn cable(module: &str, port: &str) -> Value {
    json!({ "type": "cable", "module": module, "port": port, "lane": 0 })
}

/// The pitch at each of the arp's gate rises, with the step it falls in, over
/// two bars of `0 1 1 ~` played over C, E and G.
fn rises(trigger: Option<Value>) -> Vec<(usize, f32)> {
    let mut arp = json!({
        "input": [0.0, E, G],
        "index": cable("seq", "cv"),
        "indexGate": cable("seq", "gate"),
    });
    if let Some(trigger) = trigger {
        arp["trigger"] = trigger;
    }
    let ports = render_ports(
        vec![
            (
                "ROOT_CLOCK",
                "_clock",
                json!({ "tempo": 120.0, "numerator": 4, "denominator": 4 }),
            ),
            (
                "seq",
                "$cycle",
                json!({ "pattern": mini_payload("0 1 1 ~") }),
            ),
            ("arp", "$arp", arp),
        ],
        SAMPLE_RATE,
        STEP * 8,
        "arp",
    );
    let port = |name: &str| &ports.iter().find(|(port, _)| *port == name).unwrap().1;
    let (pitch, gate) = (port("output"), port("gate"));
    (0..gate.len())
        .filter(|&i| gate[i] > 2.5 && (i == 0 || gate[i - 1] < 2.5))
        .map(|i| (i / STEP, pitch[i]))
        .collect()
}

/// Each step rises once with its own note, the repeated one too, and the
/// rest stays silent.
fn every_step() -> Vec<(usize, f32)> {
    vec![(0, 0.0), (1, E), (2, E), (4, 0.0), (5, E), (6, E)]
}

#[test]
fn a_pattern_index_gates_each_step() {
    assert_eq!(rises(None), every_step());
}

#[test]
fn a_trigger_on_the_beat_plays_each_step() {
    assert_eq!(
        rises(Some(cable("ROOT_CLOCK", "beatTrigger"))),
        every_step()
    );
    assert_eq!(rises(Some(cable("seq", "trig"))), every_step());
}
