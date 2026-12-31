//! An edit to ROOT_CLOCK's tempo moves the clock of each patch it reaches
//! without a jump in the bar, and the tempo the meter shows with it.

use super::tests::{create_test_audio_state, module_spec};
use super::*;
use crate::param_edits::tests::ops;
use modular_core::types::{ClockMessages, ROOT_CLOCK_ID};
use modular_core::{PatchGraph, types::Message};

const SR: f32 = 44_100.0;

/// A main side and an audio side joined by their queues.
struct Engine {
    state: AudioState,
    processor: AudioProcessor,
}

impl Engine {
    fn new() -> Self {
        let (commands, command_rx, errors, error_rx, garbage, garbage_rx) = create_audio_channels();
        let state = AudioState::new_with_channels(
            commands,
            error_rx,
            garbage_rx,
            SR,
            2,
            Arc::new(MidiInputManager::new()),
            1,
        );
        let shared = AudioSharedState {
            stopped: Arc::new(AtomicBool::new(false)),
            scopes: Arc::new(Mutex::new(ScopeState::default())),
            vu_collection: Arc::new(Mutex::new(Vec::new())),
            module_states: Arc::new(Mutex::new(HashMap::new())),
            midi_manager: Arc::new(MidiInputManager::new()),
            transport_meter: Arc::clone(&state.transport_meter),
            module_profile_collection: modular_core::profiling::new_collection(),
        };
        let processor = AudioProcessor::new(command_rx, errors, garbage, shared, SR, 1);
        Self { state, processor }
    }

    /// Submit a patch at `tempo` for `trigger`.
    fn submit(&mut self, update_id: u64, tempo: f64, trigger: QueuedTrigger) {
        let clock = serde_json::json!({ "tempo": tempo, "numerator": 4, "denominator": 4 });
        let errors = self.state.handle_set_patch(
            PatchSubmission {
                graph: PatchGraph {
                    modules: vec![
                        module_spec(&ROOT_CLOCK_ID, "_clock", clock),
                        module_spec(
                            "ROOT_OUTPUT",
                            "$signal",
                            serde_json::json!({ "value": 0.0 }),
                        ),
                    ],
                    ..Default::default()
                },
                sample_rate: SR,
                update_id,
                wav_data: HashMap::new(),
                drawing_data: HashMap::new(),
                transport_meta: Some(TransportMeta {
                    tempo,
                    numerator: 4,
                    denominator: 4,
                    tempo_set: true,
                }),
            },
            CommitTiming::on(trigger),
        );
        assert!(errors.is_empty());
        self.processor.process_commands();
    }

    /// Swap the waiting update in and report it, as the callback does.
    fn land(&mut self) {
        let (update, _) = self
            .processor
            .queued_update
            .take()
            .expect("an update waits");
        let update_id = update.update_id;
        self.processor.apply_patch_update(update, 0);
        self.state
            .transport_meter
            .write_applied_update_id(update_id);
    }

    fn set_tempo(&mut self, tempo: f64) {
        let edit = ops(serde_json::json!([{ "op": "set", "path": ["tempo"], "value": tempo }]));
        for edited in self
            .state
            .edit_module(ROOT_CLOCK_ID.to_string(), "_clock".into(), edit, SR)
            .unwrap()
        {
            self.state.send_edited(edited);
        }
        self.processor.process_commands();
    }

    /// The song position, in bars, `samples` later.
    fn play(&self, samples: usize) -> f64 {
        let clock = &self.processor.patch.sampleables[&*ROOT_CLOCK_ID];
        let mut playhead = 0.0;
        for _ in 0..samples {
            clock.start_block();
            playhead = clock.get_value_at_f64("playhead", 0, 0);
        }
        playhead
    }

    fn shown_bpm(&self) -> f64 {
        self.state.transport_meter.read_bpm()
    }
}

/// An engine playing at 120 BPM, a bar of which is 88,200 samples.
fn playing() -> Engine {
    let mut engine = Engine::new();
    engine.submit(1, 120.0, QueuedTrigger::Immediate);
    engine.land();
    engine
        .processor
        .patch
        .dispatch_message(&Message::Clock(ClockMessages::Start))
        .unwrap();
    engine
}

#[test]
fn a_tempo_edit_carries_on_from_the_same_place_in_the_bar() {
    let mut engine = playing();
    let before = engine.play(100_000);
    engine.set_tempo(60.0);
    assert_eq!(engine.shown_bpm(), 60.0);

    let moved = engine.play(44_100) - before;
    assert!(
        (moved - 0.25).abs() < 1e-6,
        "a second at 60 BPM is a quarter of a bar, got {moved}"
    );
}

#[test]
fn a_tempo_edit_lands_in_the_waiting_update_too() {
    let mut engine = playing();
    engine.submit(2, 90.0, QueuedTrigger::NextBar);
    assert_eq!(engine.shown_bpm(), 120.0);

    engine.set_tempo(150.0);
    assert_eq!(engine.shown_bpm(), 150.0);
    engine.land();
    assert_eq!(engine.shown_bpm(), 150.0);
    let before = engine.play(1);
    let moved = engine.play(44_100) - before;
    assert!((moved - 0.625).abs() < 1e-6, "got {moved}");
}

#[test]
fn a_session_keeps_its_own_tempo_on_the_meter() {
    let mut engine = playing();
    engine.processor.external_clock.install_session_clock(Some(
        crate::session_clock::SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 0.0,
            tempo: 120.0,
            numerator: 4,
            denominator: 4,
            next_origin_bar: None,
            next_tempo: None,
            next_numerator: None,
            next_denominator: None,
            next_reset_bar: None,
            restart_epoch: None,
        },
    ));
    engine.set_tempo(60.0);
    assert_eq!(engine.shown_bpm(), 120.0);
}

#[test]
fn an_edit_before_any_patch_sends_nothing() {
    let state = create_test_audio_state();
    let edit = ops(serde_json::json!([{ "op": "set", "path": ["tempo"], "value": 90.0 }]));
    let rebuilt = state
        .edit_module(ROOT_CLOCK_ID.to_string(), "_clock".into(), edit, SR)
        .unwrap();
    assert!(rebuilt.is_empty());
}
