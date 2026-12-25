use std::collections::HashMap;

use serde_json::json;

use modular_runtime::patch::Patch;
use modular_runtime::types::{
    ClockMessages, Connect, Message, MessageHandler, MessageTag, MidiControlChange, MidiNoteOff,
    MidiNoteOn, Sampleable, Signal, SignalExt,
};

#[derive(Default)]
struct DummySampleable {
    id: String,
    module_type: String,
    outputs: HashMap<String, f32>,
}

impl DummySampleable {
    fn new(
        id: &str,
        module_type: &str,
        outputs: impl IntoIterator<Item = (impl Into<String>, f32)>,
    ) -> Self {
        Self {
            id: id.to_string(),
            module_type: module_type.to_string(),
            outputs: outputs.into_iter().map(|(k, v)| (k.into(), v)).collect(),
        }
    }
}

impl Sampleable for DummySampleable {
    fn get_id(&self) -> &str {
        &self.id
    }

    fn get_module_type(&self) -> &str {
        &self.module_type
    }

    fn connect(&self, _patch: &Patch) {
        println!("Connecting DummySampleable {}", self.id);
    }

    fn start_block(&self) {}

    fn ensure_processed_to(&self, _target: usize) {}

    fn ensure_processed(&self) {}

    fn get_value_at(&self, port: &str, _ch: usize, _index: usize) -> f32 {
        *self.outputs.get(port).unwrap_or(&0.0)
    }

    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
}

impl MessageHandler for DummySampleable {}

fn make_empty_patch() -> Patch {
    Patch::new()
}

fn make_patch_with_sampleable(sampleable: Box<dyn Sampleable>) -> Patch {
    let mut patch = Patch::new();
    patch
        .sampleables
        .insert(sampleable.get_id().to_owned(), sampleable);

    patch
}

fn approx_eq(a: f32, b: f32, eps: f32) {
    assert!(
        (a - b).abs() <= eps,
        "expected {a} ~ {b} (eps {eps}), diff {}",
        (a - b).abs()
    );
}

#[test]
fn option_signal_none_value_or() {
    let s: Option<Signal> = None;
    approx_eq(s.value_or(42.0), 42.0, 1e-6);
    approx_eq(s.value_or_zero(), 0.0, 1e-6);
}

#[test]
fn option_signal_some_value_or() {
    let s: Option<Signal> = Some(Signal::Volts(3.5));
    approx_eq(s.value_or(42.0), 3.5, 1e-6);
    approx_eq(s.value_or_zero(), 3.5, 1e-6);
}

#[test]
fn signal_deserializes_a_cable() {
    let cable: Signal =
        serde_json::from_value(json!({"type":"cable","module":"m1","port":"out"})).unwrap();
    match cable {
        Signal::Cable {
            module,
            port,
            resolved,
            lane,
            ..
        } => {
            assert_eq!(module, "m1");
            assert_eq!(port, "out");
            assert_eq!(lane, 0);
            assert!(resolved.is_none());
        }
        other => panic!("expected Signal::Cable, got {other:?}"),
    }
}

#[test]
fn signal_cable_connect_and_read() {
    let sampleable: Box<dyn Sampleable> =
        Box::new(DummySampleable::new("m1", "dummy", [("out", 3.5)]));
    let patch = make_patch_with_sampleable(sampleable);

    let mut s = Signal::cable("m1", "out", 0);

    // Before connect, cable reads 0.0 because the cache is unresolved.
    approx_eq(s.get_value(), 0.0, 1e-6);

    s.connect(&patch);

    match &s {
        Signal::Cable { resolved, .. } => assert!(resolved.is_some()),
        other => panic!("expected Signal::Cable, got {other:?}"),
    }

    approx_eq(s.get_value(), 3.5, 1e-6);
}

#[test]
fn signal_cable_reconnect_to_missing_source_clears_resolved_and_reads_zero() {
    let sampleable: Box<dyn Sampleable> =
        Box::new(DummySampleable::new("m1", "dummy", [("out", 3.5)]));
    let patch = make_patch_with_sampleable(sampleable);
    let empty_patch = make_empty_patch();

    let mut s = Signal::cable("m1", "out", 0);

    s.connect(&patch);
    approx_eq(s.get_value(), 3.5, 1e-6);

    s.connect(&empty_patch);

    match &s {
        Signal::Cable { resolved, .. } => assert!(resolved.is_none()),
        other => panic!("expected Signal::Cable, got {other:?}"),
    }

    approx_eq(s.get_value(), 0.0, 1e-6);
}

#[test]
fn signal_cable_reconnect_to_replacement_source_rebinds_resolved_and_reads_new_value() {
    let first: Box<dyn Sampleable> = Box::new(DummySampleable::new("m1", "dummy", [("out", 3.5)]));
    let second: Box<dyn Sampleable> =
        Box::new(DummySampleable::new("m1", "dummy", [("out", 7.25)]));
    let first_patch = make_patch_with_sampleable(first);
    let second_patch = make_patch_with_sampleable(second);

    let mut s = Signal::cable("m1", "out", 0);

    s.connect(&first_patch);
    let first_resolved = match &s {
        Signal::Cable { resolved, .. } => {
            approx_eq(s.get_value(), 3.5, 1e-6);
            *resolved
        }
        other => panic!("expected Signal::Cable, got {other:?}"),
    };

    s.connect(&second_patch);

    match &s {
        Signal::Cable { resolved, .. } => {
            assert!(resolved.is_some());
            assert_ne!(*resolved, first_resolved);
        }
        other => panic!("expected Signal::Cable, got {other:?}"),
    }

    approx_eq(s.get_value(), 7.25, 1e-6);
}

#[test]
fn enum_tag_derive_generates_payload_free_enum() {
    #[derive(modular_derive::EnumTag)]
    #[expect(dead_code, reason = "the payloads exist to exercise the derive")]
    enum E<'a, T> {
        A,
        B(u32),
        C { x: i32, y: &'a T },
    }

    let t = 123u8;

    let a: E<'_, u8> = E::A;
    assert_eq!(a.tag(), ETag::A);

    let b: E<'_, u8> = E::B(42);
    assert_eq!(b.tag(), ETag::B);

    let c: E<'_, u8> = E::C { x: -7, y: &t };
    assert_eq!(c.tag(), ETag::C);
}

#[test]
fn message_handlers_dispatch_each_listed_message_to_its_handler() {
    #[derive(Debug, PartialEq)]
    enum Received {
        Clock(ClockMessages),
        NoteOn(u8, u8, u8),
        Cc(u8, u8, u8),
        Panic,
    }

    #[derive(Default)]
    struct L {
        received: Vec<Received>,
    }

    impl L {
        fn on_clock(&mut self, m: &ClockMessages) -> napi::Result<()> {
            self.received.push(Received::Clock(*m));
            Ok(())
        }

        fn on_midi_note(&mut self, msg: &MidiNoteOn) -> napi::Result<()> {
            self.received
                .push(Received::NoteOn(msg.channel, msg.note, msg.velocity));
            Ok(())
        }

        fn on_midi_cc(&mut self, msg: &MidiControlChange) -> napi::Result<()> {
            self.received
                .push(Received::Cc(msg.channel, msg.cc, msg.value));
            Ok(())
        }

        fn on_panic(&mut self) -> napi::Result<()> {
            self.received.push(Received::Panic);
            Ok(())
        }
    }

    struct LSampleable {
        module: std::cell::UnsafeCell<L>,
    }

    modular_derive::message_handlers!(impl L {
        Clock(m) => L::on_clock,
        MidiNoteOn(msg) => L::on_midi_note,
        MidiCC(msg) => L::on_midi_cc,
        MidiPanic => L::on_panic,
    });

    let s = LSampleable {
        module: std::cell::UnsafeCell::new(L::default()),
    };

    assert_eq!(
        s.handled_message_tags(),
        &[
            MessageTag::Clock,
            MessageTag::MidiNoteOn,
            MessageTag::MidiCC,
            MessageTag::MidiPanic,
        ]
    );

    let messages = [
        Message::Clock(ClockMessages::Stop),
        Message::MidiNoteOn(MidiNoteOn {
            device: None,
            channel: 2,
            note: 60,
            velocity: 100,
        }),
        Message::MidiCC(MidiControlChange {
            device: None,
            channel: 1,
            cc: 7,
            value: 64,
        }),
        Message::MidiPanic,
        Message::MidiNoteOff(MidiNoteOff {
            device: None,
            channel: 2,
            note: 60,
            velocity: 0,
        }),
    ];
    for message in &messages {
        s.handle_message(message).unwrap();
    }

    assert_eq!(
        s.module.into_inner().received,
        vec![
            Received::Clock(ClockMessages::Stop),
            Received::NoteOn(2, 60, 100),
            Received::Cc(1, 7, 64),
            Received::Panic,
        ]
    );
}

#[test]
fn connect_noop_for_non_cable_and_non_track_signals() {
    let mut s = Signal::Volts(1.0);
    let patch = make_empty_patch();
    s.connect(&patch);
    approx_eq(s.get_value(), 1.0, 1e-6);
}

fn source(module: &str, port: &str) -> modular_runtime::types::CableSource {
    modular_runtime::types::CableSource {
        module: module.to_string(),
        port: port.to_string(),
    }
}

#[test]
fn collect_cables_volts_emits_nothing() {
    use modular_runtime::types::Connect;
    let s = Signal::Volts(1.5);
    let mut sink = Vec::new();
    s.collect_cables(&mut sink);
    assert!(sink.is_empty());
}

#[test]
fn collect_cables_cable_emits_module_and_port() {
    use modular_runtime::types::Connect;
    let s = Signal::cable("OSC1", "out", 0);
    let mut sink = Vec::new();
    s.collect_cables(&mut sink);
    assert_eq!(sink, vec![source("OSC1", "out")]);
}

#[test]
fn collect_cables_container_forwarding() {
    use modular_runtime::types::Connect;
    let signals: Vec<Signal> = vec![
        Signal::Volts(0.0),
        Signal::cable("A", "out", 0),
        Signal::cable("B", "trig", 1),
    ];
    let mut sink = Vec::new();
    signals.collect_cables(&mut sink);
    assert_eq!(sink, vec![source("A", "out"), source("B", "trig")]);
}

#[test]
fn collect_cables_primitive_noop() {
    use modular_runtime::types::Connect;
    let mut sink = Vec::new();
    1.5f32.collect_cables(&mut sink);
    42usize.collect_cables(&mut sink);
    "foo".to_string().collect_cables(&mut sink);
    assert!(sink.is_empty());
}

#[test]
fn collect_cables_buffer_emits_source_module() {
    use modular_runtime::types::{Buffer, Connect};
    let buf = Buffer::new("RECORDER".into(), "out".into(), 2);
    let mut sink = Vec::new();
    buf.collect_cables(&mut sink);
    assert_eq!(sink, vec![source("RECORDER", "out")]);
}

/// A source whose every output reads `100 * lane + slot`, so a reader shows
/// which lane and block slot it fetched.
struct SlotSource {
    id: &'static str,
}

impl Sampleable for SlotSource {
    fn get_id(&self) -> &str {
        self.id
    }

    fn get_module_type(&self) -> &str {
        "slots"
    }

    fn connect(&self, _patch: &Patch) {}

    fn start_block(&self) {}

    fn ensure_processed_to(&self, _target: usize) {}

    fn ensure_processed(&self) {}

    fn get_value_at(&self, _port: &str, lane: usize, index: usize) -> f32 {
        (100 * lane + index) as f32
    }

    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
}

impl MessageHandler for SlotSource {}

#[test]
fn a_cable_reads_the_slot_its_injected_index_names() {
    use std::cell::Cell;

    let patch = make_patch_with_sampleable(Box::new(SlotSource { id: "m1" }));
    let index = Cell::new(0usize);
    let mut s = Signal::cable("m1", "out", 0);
    s.connect(&patch);
    s.inject_index_ptr(&index);

    approx_eq(s.get_value(), 0.0, 0.0);
    index.set(2);
    approx_eq(s.get_value(), 2.0, 0.0);
}

#[test]
fn a_poly_signal_passes_its_index_to_every_cable_lane() {
    use modular_runtime::poly::PolySignal;
    use std::cell::Cell;

    let mut patch = make_patch_with_sampleable(Box::new(SlotSource { id: "A" }));
    patch
        .sampleables
        .insert("B".to_owned(), Box::new(SlotSource { id: "B" }));
    let index = Cell::new(3usize);
    let mut poly = PolySignal::poly(&[
        Signal::cable("A", "out", 0),
        Signal::Volts(1.0),
        Signal::cable("B", "trig", 1),
    ]);
    poly.connect(&patch);
    poly.inject_index_ptr(&index);

    approx_eq(poly.get_value(0), 3.0, 0.0);
    approx_eq(poly.get_value(1), 1.0, 0.0);
    approx_eq(poly.get_value(2), 103.0, 0.0);
}
