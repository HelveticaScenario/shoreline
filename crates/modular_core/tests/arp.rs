//! `$arp` stepped by a `$cycle`, whose `gate` also drives `indexGate` as the
//! DSL patches it.

use serde_json::{Value, json};

mod common;
use common::*;

const E: f32 = 4.0 / 12.0;
const G: f32 = 7.0 / 12.0;
fn cable(module: &str, port: &str) -> Value {
    json!({ "type": "cable", "module": module, "port": port, "lane": 0 })
}

/// A transport, and a pattern of one step per beat over C, E and G with a
/// rest and a repeated step.
struct Case {
    sample_rate: f32,
    tempo: f64,
    meter: (usize, usize),
    pattern: &'static str,
}

const FOUR: &str = "0 1 1 ~";
const FIVE: &str = "0 1 1 ~ 2";
const SEVEN: &str = "0 1 1 ~ 2 2 ~";

const CASES: [Case; 10] = [
    case(48_000.0, 120.0, (4, 4), FOUR),
    case(48_000.0, 60.0, (4, 4), FOUR),
    case(48_000.0, 90.0, (4, 4), FOUR),
    case(48_000.0, 100.0, (4, 4), FOUR),
    case(48_000.0, 125.0, (4, 4), FOUR),
    case(48_000.0, 120.0, (7, 8), SEVEN),
    case(48_000.0, 90.0, (5, 4), FIVE),
    case(48_000.0, 128.0, (5, 4), FIVE),
    case(44_100.0, 174.0, (7, 8), SEVEN),
    case(96_000.0, 120.0, (4, 4), FOUR),
];

const fn case(sample_rate: f32, tempo: f64, meter: (usize, usize), pattern: &'static str) -> Case {
    Case {
        sample_rate,
        tempo,
        meter,
        pattern,
    }
}

impl Case {
    fn samples_per_beat(&self) -> f64 {
        self.sample_rate as f64 * 60.0 / self.tempo * 4.0 / self.meter.1 as f64
    }

    /// The sample and pitch of each rise of the arp's gate over eight bars.
    fn rises(&self, trigger: Option<Value>) -> Vec<(usize, f32)> {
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
                    json!({
                        "tempo": self.tempo,
                        "numerator": self.meter.0,
                        "denominator": self.meter.1,
                    }),
                ),
                (
                    "seq",
                    "$cycle",
                    json!({ "pattern": mini_payload(self.pattern) }),
                ),
                ("arp", "$arp", arp),
            ],
            self.sample_rate,
            (self.samples_per_beat() * (self.meter.0 * 8) as f64) as usize - 100,
            "arp",
        );
        let port = |name: &str| &ports.iter().find(|(port, _)| *port == name).unwrap().1;
        let (pitch, gate) = (port("output"), port("gate"));
        (0..gate.len())
            .filter(|&i| gate[i] > 2.5 && (i == 0 || gate[i - 1] < 2.5))
            .map(|i| (i, pitch[i]))
            .collect()
    }

    /// The beat and pitch of each step that isn't a rest over eight bars.
    fn notes(&self) -> Vec<(usize, f32)> {
        let steps: Vec<&str> = self.pattern.split(' ').collect();
        (0..self.meter.0 * 8)
            .filter_map(|beat| {
                let pitch = match steps[beat % steps.len()] {
                    "0" => 0.0,
                    "1" => E,
                    "2" => G,
                    _ => return None,
                };
                Some((beat, pitch))
            })
            .collect()
    }

    fn name(&self) -> String {
        let Self {
            sample_rate,
            tempo,
            meter: (n, d),
            ..
        } = self;
        format!("{sample_rate} Hz, {tempo} BPM, {n}/{d}")
    }
}

#[test]
fn a_pattern_index_gates_each_step() {
    for case in &CASES {
        let rises: Vec<_> = case
            .rises(None)
            .into_iter()
            .map(|(i, pitch)| ((i as f64 / case.samples_per_beat()) as usize, pitch))
            .collect();
        assert_eq!(rises, case.notes(), "{}", case.name());
    }
}

#[test]
fn a_trigger_on_the_beat_plays_the_same_steps() {
    for case in &CASES {
        let untriggered = case.rises(None);
        for (module, port) in [("ROOT_CLOCK", "beatTrigger"), ("seq", "trig")] {
            assert_eq!(
                case.rises(Some(cable(module, port))),
                untriggered,
                "{module} {port}, {}",
                case.name()
            );
        }
    }
}
