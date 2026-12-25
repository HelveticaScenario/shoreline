//! `$arp` stepped by a `$cycle` or playing the notes of one, whose `gate` also
//! drives `indexGate` or `gate` as the DSL patches it.

use std::collections::HashMap;

use modular_core::dsp::utils::min_gate_samples;
use modular_core::patch::Patch;
use modular_core::types::SameIds;
use serde_json::{Value, json};

mod common;
use common::*;

const E: f32 = 4.0 / 12.0;
const G: f32 = 7.0 / 12.0;

fn cable(module: &str, port: &str) -> Value {
    lane_cable(module, port, 0)
}

fn lane_cable(module: &str, port: &str, lane: usize) -> Value {
    json!({ "type": "cable", "module": module, "port": port, "lane": lane })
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
        // The pattern holds its gate low this long as a step starts.
        let low = min_gate_samples(case.sample_rate) as f64;
        let rises: Vec<_> = case
            .rises(None)
            .into_iter()
            .map(|(i, pitch)| {
                let beats = i as f64 / case.samples_per_beat();
                let late = beats.fract() * case.samples_per_beat();
                assert!(late <= low, "{late} samples late, {}", case.name());
                (beats as usize, pitch)
            })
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

/// Tempos in 4/4 at 48 kHz.
const TEMPOS: [f64; 5] = [90.0, 100.0, 120.0, 125.0, 133.3];

/// The pitch and gate of every sample of an arp over four bars of 4/4 at
/// 48 kHz, playing the lanes of the given `$cycle`s, whose lane counts come
/// with them. `extra` adds params to the arp, which may read a `$cycle` named
/// `index`.
fn play(tempo: f64, notes: &[(&str, usize)], index: &str, extra: Value) -> Vec<(f32, bool)> {
    let ids: Vec<String> = (0..notes.len()).map(|i| format!("notes{i}")).collect();
    let lanes = |port: &str| -> Vec<Value> {
        ids.iter()
            .zip(notes)
            .flat_map(|(id, (_, n))| (0..*n).map(move |lane| lane_cable(id, port, lane)))
            .collect()
    };
    let mut arp = json!({ "input": lanes("cv"), "gate": lanes("gate"), "index": 0.0 });
    for (name, value) in extra.as_object().unwrap() {
        arp[name] = value.clone();
    }
    let mut modules = vec![
        (
            "ROOT_CLOCK",
            "_clock",
            json!({ "tempo": tempo, "numerator": 4, "denominator": 4 }),
        ),
        ("index", "$cycle", json!({ "pattern": mini_payload(index) })),
        ("arp", "$arp", arp),
    ];
    for (id, (pattern, n)) in ids.iter().zip(notes) {
        modules.push((
            id,
            "$cycle",
            json!({ "pattern": mini_payload(pattern), "lanes": n }),
        ));
    }
    let samples = (beat(tempo) * 16.0) as usize - 100;
    let ports = render_ports(modules, SAMPLE_RATE, samples, "arp");
    let port = |name: &str| &ports.iter().find(|(port, _)| *port == name).unwrap().1;
    port("output")
        .iter()
        .zip(port("gate"))
        .map(|(&pitch, &gate)| (pitch, gate > 2.5))
        .collect()
}

fn beat(tempo: f64) -> f64 {
    SAMPLE_RATE as f64 * 60.0 / tempo
}

fn with_trigger(params: &Value, trigger: (&str, &str)) -> Value {
    let mut params = params.clone();
    params["trigger"] = cable(trigger.0, trigger.1);
    params
}

/// Where `a` first differs from `b`, with what each plays there.
fn difference<T: PartialEq + Copy>(a: &[T], b: &[T]) -> Option<(usize, T, T)> {
    a.iter()
        .zip(b)
        .enumerate()
        .find(|(_, (a, b))| a != b)
        .map(|(i, (a, b))| (i, *a, *b))
}

/// An edge on each step of the notes plays exactly what no trigger does.
#[test]
fn a_trigger_on_the_notes_steps_plays_every_note() {
    let beat_trigger = ("ROOT_CLOCK", "beatTrigger");
    let bar_trigger = ("ROOT_CLOCK", "barTrigger");
    let own = ("notes0", "trig");
    // A note a beat, chords with a resting lane, and a note a bar.
    let notes = [
        ("0 1 2 3", 1, [beat_trigger, own]),
        ("[0,3] 1 [2,4] 1", 2, [beat_trigger, own]),
        ("<0 1 2 3>", 1, [bar_trigger, own]),
    ];
    for tempo in TEMPOS {
        for (pattern, lanes, triggers) in notes {
            for trigger in triggers {
                let free = play(tempo, &[(pattern, lanes)], "0", json!({}));
                let triggered = with_trigger(&json!({}), trigger);
                let triggered = play(tempo, &[(pattern, lanes)], "0", triggered);
                assert!(free.iter().filter(|(_, gate)| *gate).count() > free.len() / 2);
                assert_eq!(
                    difference(&triggered, &free),
                    None,
                    "{pattern}, {trigger:?}, {tempo} BPM"
                );
            }
        }
    }
}

#[test]
fn a_trigger_plays_a_pattern_index_over_pattern_notes() {
    let index = cable("index", "cv");
    let ungated = json!({ "index": index });
    let gated = json!({ "index": index, "indexGate": cable("index", "gate") });
    for tempo in TEMPOS {
        for params in [&ungated, &gated] {
            // The notes step every beat, every bar and every other beat.
            for notes in [("0 1 2 3", 1), ("<[0,1,2] [3,4,5]>", 3), ("[0,1] [2,3]", 2)] {
                let free = play(tempo, &[notes], "0 1 1 ~", params.clone());
                let triggered = with_trigger(params, ("ROOT_CLOCK", "beatTrigger"));
                let triggered = play(tempo, &[notes], "0 1 1 ~", triggered);
                assert_eq!(
                    difference(&triggered, &free),
                    None,
                    "{notes:?}, {params}, {tempo} BPM"
                );
            }
        }
    }
}

/// While one voice holds and another starts a note on the edge, the arp keeps
/// its last note until the new one is on, then moves to it once.
#[test]
fn a_trigger_waits_for_the_stepping_notes_of_a_chord() {
    let notes = [("9", 1), ("0 1 2 3", 1)];
    let trigger = ("ROOT_CLOCK", "beatTrigger");
    for tempo in TEMPOS {
        let still = play(tempo, &notes, "0", with_trigger(&json!({}), trigger));
        let index = json!({ "index": cable("index", "cv") });
        let moving = play(tempo, &notes, "0 1", with_trigger(&index, trigger));
        for (name, played, expected) in [
            ("still", &still, &[0.0, 1.0, 2.0, 3.0][..]),
            // The index moves on the third beat, and the held note plays on.
            ("moving", &moving, &[0.0, 1.0, 9.0][..]),
        ] {
            // Runs of one pitch while the gate is high.
            let mut heard: Vec<f32> = Vec::new();
            let mut was_high = false;
            for &(pitch, high) in played {
                if high && (!was_high || heard.last() != Some(&pitch)) {
                    heard.push(pitch);
                }
                was_high = high;
            }
            assert_eq!(heard, expected.repeat(4), "{name}, {tempo} BPM");
        }
    }
}

#[test]
fn a_trigger_finds_released_notes_released() {
    let trigger = with_trigger(&json!({}), ("ROOT_CLOCK", "beatTrigger"));
    for tempo in TEMPOS {
        let played = play(tempo, &[("0 ~ [1,2] ~", 2)], "0", trigger.clone());
        for b in 0..16 {
            let from = (b as f64 * beat(tempo)) as usize + 20;
            let to = ((b + 1) as f64 * beat(tempo)) as usize - 20;
            let to = to.min(played.len());
            assert!(
                played[from..to]
                    .iter()
                    .all(|(_, high)| *high == (b % 2 == 0)),
                "beat {b}, {tempo} BPM"
            );
        }
    }
}

#[test]
fn a_lane_dropped_after_an_edge_waits_for_a_trigger_when_it_returns() {
    let mut playing: Option<Patch> = None;
    // Updates the arp and plays `samples` samples, returning each lane's gate.
    let mut update = |index: &[u32], trigger: f64, samples: usize| -> Vec<bool> {
        let params = json!({
            "input": [0.0, E],
            "gate": [5.0, 0.0],
            "index": index,
            "trigger": trigger,
        });
        let graph = make_graph(vec![("arp", "$arp", params)]);
        let next = from_graph(&graph, SAMPLE_RATE, 1, &HashMap::new()).unwrap();
        let arp = &next.sampleables["arp"];
        if let Some(old) = &playing {
            arp.transfer_state_from(old.sampleables["arp"].as_ref(), &SameIds);
            next.connect_all();
        }
        for _ in 0..samples {
            process_frame(&next);
        }
        let gates = (0..index.len())
            .map(|lane| arp.get_value_at("gate", lane, 0) > 2.5)
            .collect();
        playing = Some(next);
        gates
    };
    update(&[0, 1], 0.0, 1);
    // With one of the two notes held, an edge leaves both lanes waiting for
    // the other for longer than this.
    assert_eq!(update(&[0, 1], 5.0, 3), [false, false]);
    assert_eq!(update(&[0], 0.0, 5000), [true]);
    assert_eq!(update(&[0, 1], 0.0, 5000), [true, false]);
    assert_eq!(update(&[0, 1], 5.0, 20), [true, true]);
}
