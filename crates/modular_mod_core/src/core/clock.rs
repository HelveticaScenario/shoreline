use deserr::Deserr;
use modular_runtime::napi::Result;
use schemars::JsonSchema;

use crate::seq::groove::{GrooveFollower, GrooveTemplate};
use modular_dsp_common::utils::{SchmittTrigger, TempGate, TempGateState, min_gate_samples};
use modular_runtime::PolyOutput;
use modular_runtime::module_docs::ModuleDocs;
use modular_runtime::param_errors::ModuleParamErrors;
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::{ClockMessages, ExternalClockState};

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields, validate = validate_clock_params -> ModuleParamErrors)]
struct ClockParams {
    #[input("tempo in beats per minute", range = (1.0, ..))]
    tempo: f64,
    #[input("beats per bar: the top of the time signature", range = (1, ..))]
    numerator: u32,
    #[input("beat value: the bottom of the time signature", range = (1, ..))]
    denominator: u32,
    #[input("the global groove, reported on `grooveOffset`, `grooveVelocity` and `grooveTrigger`")]
    #[serde(default = "GrooveTemplate::straight")]
    #[deserr(default = GrooveTemplate::straight())]
    groove: GrooveTemplate,
}

fn validate_clock_params(
    params: ClockParams,
    _location: deserr::ValuePointerRef,
) -> std::result::Result<ClockParams, ModuleParamErrors> {
    if let Err(msg) = params.groove.validate() {
        let mut err = ModuleParamErrors::default();
        err.add("groove".to_string(), msg);
        return Err(err);
    }
    Ok(params)
}

#[derive(Clone, Copy)]
struct ExternalClockSync {
    bar_phase: f64,
    bpm: f64,
    bar_index: Option<u64>,
    time_signature: Option<(u32, u32)>,
}

struct ClockState {
    phase: f64,
    ppq_phase: f64,
    beat_phase: f64,
    /// Detects bar-boundary zero-crossings on (phase_increment − phase).
    bar_schmitt: SchmittTrigger,
    /// Detects PPQ-boundary zero-crossings.
    ppq_schmitt: SchmittTrigger,
    /// Detects beat-boundary zero-crossings.
    beat_schmitt: SchmittTrigger,
    /// Multi-sample bar trigger pulse.
    bar_gate: TempGate,
    /// Multi-sample PPQ trigger pulse.
    ppq_gate: TempGate,
    /// Multi-sample beat trigger pulse.
    beat_gate: TempGate,
    running: bool,
    loop_index: u64,
    external_sync: Option<ExternalClockSync>,
    has_synced: bool,
    groove: GrooveFollower,
}

impl Default for ClockState {
    fn default() -> Self {
        Self {
            phase: 0.0,
            ppq_phase: 0.0,
            beat_phase: 0.0,
            bar_schmitt: SchmittTrigger::new(0.0, 0.0),
            ppq_schmitt: SchmittTrigger::new(0.0, 0.0),
            beat_schmitt: SchmittTrigger::new(0.0, 0.0),
            bar_gate: TempGate::new_gate(TempGateState::Low),
            ppq_gate: TempGate::new_gate(TempGateState::Low),
            beat_gate: TempGate::new_gate(TempGateState::Low),
            running: true,
            loop_index: 0,
            external_sync: None,
            has_synced: false,
            groove: GrooveFollower::default(),
        }
    }
}

const CLOCK_DOCS: ModuleDocs = ModuleDocs {
    summary: "Transport clock",
    description: "The patch's tempo and bar clock, which sequencers, envelopes and synced \
                  modulation follow. Read it through the global `$clock` rather than \
                  creating one.",
    categories: &[ReferenceCategory::Sequencer],
    sections: &[],
    examples: &[],
};

#[module(
    name = "_clock", stereo = mono,
    docs = CLOCK_DOCS,
    lanes = 1,
    args(tempo, numerator, denominator),
    clock_sync,
    patch_update
)]
pub struct Clock {
    outputs: ClockOutputs,
    state: ClockState,
    params: ClockParams,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ClockOutputs {
    #[output(
        "playhead",
        "song position in bars: 2.5 is halfway through the third bar",
        type = cv,
        precision = f64,
        default
    )]
    playhead: PolyOutput,
    #[output("barTrigger", "fires at the start of each bar", type = trig)]
    bar_trigger: f32,
    #[output("beatTrigger", "fires at the start of each beat", type = trig)]
    beat_trigger: f32,
    #[output("ramp", "rises across each bar, then resets", type = cv, range = (0.0, 5.0))]
    ramp: f32,
    #[output("ppqTrigger", "fires 48 times per quarter note", type = trig)]
    ppq_trigger: f32,
    #[output("beatInBar", "the current beat within the bar, counting from 0", type = cv)]
    beat_in_bar: f32,
    #[output("tempo", "the current tempo in beats per minute", type = cv)]
    tempo: f32,
    #[output("barLength", "quarter notes per bar: 4 in 4/4, 3 in 6/8", type = cv)]
    bar_length: f32,
    #[output(
        "grooveOffset",
        "how far the global groove shifts the playhead, in bars",
        type = cv
    )]
    groove_offset: f32,
    #[output("grooveVelocity", "velocity of the current global groove step", type = cv, range = (0.0, 5.0))]
    groove_velocity: f32,
    #[output("grooveTrigger", "fires at the start of each global groove step", type = trig)]
    groove_trigger: f32,
}

message_handlers!(impl Clock {
    Clock(m) => Clock::on_clock_message,
});

impl Clock {
    /// Inject one sample's worth of Link transport state. Called by the
    /// audio callback before each inner `update`, so the clock can resolve
    /// triggers on the exact sample boundary the peer's timeline lands on.
    pub fn sync_external_clock_impl(&mut self, state: ExternalClockState) {
        self.state.external_sync = Some(ExternalClockSync {
            bar_phase: state.bar_phase,
            bpm: state.bpm,
            bar_index: state.bar_index,
            time_signature: state.time_signature,
        });
    }

    pub fn clear_external_sync(&mut self) {
        self.state.external_sync = None;
        if self.state.has_synced {
            self.state.has_synced = false;
            self.reanchor_sub_phases();
        }
    }

    fn reanchor_sub_phases(&mut self) {
        let numerator = self.params.numerator.max(1) as f64;
        let denominator = self.params.denominator.max(1) as f64;
        self.state.beat_phase = self.state.phase % (1.0 / numerator);
        let quarter_notes_per_bar = numerator * 4.0 / denominator;
        self.state.ppq_phase = self.state.phase % (1.0 / (12.0 * quarter_notes_per_bar));
    }

    /// Zero the bar (loop) index without touching the bar phase. Called when a
    /// buffer switch is applied under Ableton Link: the shared timeline drives
    /// `phase` via external sync, so only the locally-accumulated bar count is
    /// reset, restarting the incoming song at bar 0. The next `update` recomputes
    /// `playhead` from this value; a backward phase step from the post-swap
    /// re-fill is not a bar wrap, so the index stays at zero until a genuine
    /// wrap advances it.
    pub fn reset_loop_index_impl(&mut self) {
        self.state.loop_index = 0;
        self.publish_playhead();
    }

    /// Publish the song position: completed bars plus the phase within the
    /// current bar.
    fn publish_playhead(&mut self) {
        let bars = self.state.loop_index as f64 + self.state.phase;
        self.outputs.playhead.set_f64(0, bars);
    }

    /// Groove outputs for a transport parked at zero.
    fn park_groove(&mut self) {
        self.outputs.groove_offset = 0.0;
        self.outputs.groove_velocity = self.params.groove.velocity_at_step(0);
        self.outputs.groove_trigger = 0.0;
    }

    fn update_groove(&mut self, sample_rate: f32) {
        let straight = self.outputs.playhead.get_f64(0);
        let frame = self
            .state
            .groove
            .advance(&self.params.groove, straight, sample_rate);
        self.outputs.groove_offset = frame.offset;
        self.outputs.groove_velocity = frame.velocity;
        self.outputs.groove_trigger = frame.trigger;
    }

    fn update(&mut self, sample_rate: f32) {
        // Time signature: numerator = beats per bar, denominator = beat value,
        // floored at 1 to avoid division by zero. Like the tempo, the meter is
        // published even while stopped.
        let numerator = self.params.numerator.max(1) as f64;
        let denominator = self.params.denominator.max(1) as f64;
        self.outputs.bar_length = (numerator * 4.0 / denominator) as f32;

        // External clock sync: override free-running clock with Link or session clock data.
        if let Some(sync) = self.state.external_sync.take() {
            let (numerator, denominator) = match sync.time_signature {
                Some((n, d)) => (n.max(1) as f64, d.max(1) as f64),
                None => (numerator, denominator),
            };
            self.outputs.bar_length = (numerator * 4.0 / denominator) as f32;
            self.state.running = true;
            self.params.tempo = sync.bpm;
            self.outputs.tempo = sync.bpm as f32;

            let old_phase = self.state.phase;
            let first_sync_frame = !self.state.has_synced;
            self.state.has_synced = true;
            self.state.phase = sync.bar_phase;
            let bar_wrapped = !first_sync_frame && (old_phase - sync.bar_phase > 0.5);
            let near_downbeat = sync.bar_phase < 0.1;
            let fire_bar_gate =
                bar_wrapped || (sync.bar_index.is_some() && first_sync_frame && near_downbeat);
            self.state.loop_index = match sync.bar_index {
                Some(idx) => idx,
                None if bar_wrapped => self.state.loop_index + 1,
                None => self.state.loop_index,
            };

            // Derive beat and PPQ phases from bar phase
            let beat_period = 1.0 / numerator;
            self.state.beat_phase = sync.bar_phase % beat_period;

            let quarter_notes_per_bar = numerator * 4.0 / denominator;
            let ppq_period = 1.0 / (12.0 * quarter_notes_per_bar);
            self.state.ppq_phase = sync.bar_phase % ppq_period;

            // Detect bar boundary crossing
            let hold = min_gate_samples(sample_rate);
            if fire_bar_gate {
                self.state
                    .bar_gate
                    .set_state(TempGateState::High, TempGateState::Low, hold);
            }
            self.outputs.bar_trigger = self.state.bar_gate.process();

            // Detect beat boundary crossing (suppress spurious mid-bar frame-0
            // trigger when late-joining an already-playing session).
            let old_beat = (old_phase / beat_period).floor();
            let new_beat = (sync.bar_phase / beat_period).floor();
            let fire_beat_gate = if first_sync_frame {
                near_downbeat
            } else {
                new_beat != old_beat || bar_wrapped
            };
            if fire_beat_gate {
                self.state
                    .beat_gate
                    .set_state(TempGateState::High, TempGateState::Low, hold);
            }
            self.outputs.beat_trigger = self.state.beat_gate.process();

            // Detect PPQ boundary crossing
            let old_ppq = (old_phase / ppq_period).floor();
            let new_ppq = (sync.bar_phase / ppq_period).floor();
            let fire_ppq_gate = if first_sync_frame {
                near_downbeat
            } else {
                new_ppq != old_ppq || bar_wrapped
            };
            if fire_ppq_gate {
                self.state
                    .ppq_gate
                    .set_state(TempGateState::High, TempGateState::Low, hold);
            }
            self.outputs.ppq_trigger = self.state.ppq_gate.process();

            // Update remaining outputs
            self.outputs.beat_in_bar = (sync.bar_phase * numerator).floor() as f32;
            self.publish_playhead();
            self.outputs.ramp = sync.bar_phase as f32 * 5.0;

            self.update_groove(sample_rate);
            return;
        }

        // Tempo is a plain BPM value. It describes the transport's configuration
        // rather than its motion, so it is published even while stopped.
        let tempo = self.params.tempo.max(1.0);
        self.outputs.tempo = tempo as f32;

        if !self.state.running {
            return; // If not running, skip the rest of the update to keep outputs where they are until clock starts
        }

        let frequency_hz = tempo / 60.0;

        // Calculate phase increment per sample
        // BPM tempo is in quarter notes per minute, so frequency_hz = quarter notes per second.
        // quarter_notes_per_bar tells us how many quarter notes fit in one bar given the time sig.
        // e.g. 4/4 = 4 quarter notes, 3/4 = 3, 6/8 = 3, 7/8 = 3.5
        let quarter_notes_per_bar = numerator * 4.0 / denominator;
        let bar_frequency = frequency_hz / quarter_notes_per_bar;
        let phase_increment = bar_frequency / sample_rate as f64;

        self.state.phase += phase_increment;
        self.state.ppq_phase += phase_increment;
        self.state.beat_phase += phase_increment;

        // Wrap phase at 1.0
        if self.state.phase >= 1.0 {
            self.state.phase -= 1.0;
            self.state.loop_index += 1;
        }

        // PPQ phase wraps at 12 PPQ per quarter note (= 12 * quarter_notes_per_bar per bar)
        let ppq_period = 1.0 / (12.0 * quarter_notes_per_bar);
        if self.state.ppq_phase >= ppq_period {
            self.state.ppq_phase -= ppq_period;
        }

        // Beat phase wraps once per beat (numerator beats per bar)
        let beat_period = 1.0 / numerator;
        if self.state.beat_phase >= beat_period {
            self.state.beat_phase -= beat_period;
        }

        // Derive beat_in_bar from the bar phase
        // phase goes from 0..1 over one bar, each beat occupies 1/numerator of the bar
        self.outputs.beat_in_bar = (self.state.phase * numerator).floor() as f32;

        self.publish_playhead();

        // Generate ramp output (0 to 5V over one bar)
        self.outputs.ramp = self.state.phase as f32 * 5.0;

        let hold = min_gate_samples(sample_rate);

        // --- Trigger generation via SchmittTrigger + TempGate ---
        //
        // For each phase (bar, beat, ppq) the signal `phase_increment − phase`
        // is negative for most of the cycle and goes positive at the wrap
        // point (when phase resets near zero). A SchmittTrigger with both
        // thresholds at 0.0 detects this rising edge, and a TempGate
        // stretches the single-sample event into a multi-sample 5V pulse
        // of duration `hold` (≈16 samples at 48 kHz).

        // Bar trigger
        if self
            .state
            .bar_schmitt
            .process((phase_increment - self.state.phase) as f32)
        {
            self.state
                .bar_gate
                .set_state(TempGateState::High, TempGateState::Low, hold);
        }
        self.outputs.bar_trigger = self.state.bar_gate.process();

        // Beat trigger
        if self
            .state
            .beat_schmitt
            .process((phase_increment - self.state.beat_phase) as f32)
        {
            self.state
                .beat_gate
                .set_state(TempGateState::High, TempGateState::Low, hold);
        }
        self.outputs.beat_trigger = self.state.beat_gate.process();

        // PPQ trigger
        if self
            .state
            .ppq_schmitt
            .process((phase_increment - self.state.ppq_phase) as f32)
        {
            self.state
                .ppq_gate
                .set_state(TempGateState::High, TempGateState::Low, hold);
        }
        self.outputs.ppq_trigger = self.state.ppq_gate.process();

        self.update_groove(sample_rate);
    }

    fn on_clock_message(&mut self, m: &ClockMessages) -> Result<()> {
        match m {
            ClockMessages::Start => {
                self.state.running = true;
                self.state.has_synced = false;
                // Start implies a transport reset.
                self.state.phase = 0.0;
                self.state.ppq_phase = 0.0;
                self.state.beat_phase = 0.0;
                self.outputs.playhead.set_f64(0, 0.0);
                self.state.loop_index = 0;
                self.outputs.beat_in_bar = 0.0;
                self.state.bar_schmitt.reset();
                self.state.ppq_schmitt.reset();
                self.state.beat_schmitt.reset();
                self.state
                    .bar_gate
                    .set_state(TempGateState::Low, TempGateState::Low, 0);
                self.state
                    .ppq_gate
                    .set_state(TempGateState::Low, TempGateState::Low, 0);
                self.state
                    .beat_gate
                    .set_state(TempGateState::Low, TempGateState::Low, 0);
                self.state.groove.restart();
                self.park_groove();
            }
            ClockMessages::Stop => {
                self.state.running = false;
                self.state.has_synced = false;
                // Ensure triggers are low while stopped.
                self.outputs.bar_trigger = 0.0;
                self.outputs.beat_trigger = 0.0;
                self.outputs.ppq_trigger = 0.0;
                self.outputs.playhead.set_f64(0, 0.0);
                self.state.loop_index = 0;
                self.outputs.beat_in_bar = 0.0;
                self.park_groove();
            }
        }
        Ok(())
    }
}

impl modular_runtime::types::PatchUpdateHandler for Clock {
    fn on_patch_update(&mut self) {
        // The bar phase is the transport's ground truth; beat_phase and
        // ppq_phase are free-running offsets within it. Re-anchor them under
        // the current meter so a live time-signature edit (params replaced,
        // `state` carried over whole) keeps beatTrigger/ppqTrigger aligned
        // with barTrigger and beatInBar.
        self.reanchor_sub_phases();
    }
}

#[cfg(test)]
impl Default for ClockParams {
    fn default() -> Self {
        Self {
            tempo: 120.0,
            numerator: 4,
            denominator: 4,
            groove: GrooveTemplate::straight(),
        }
    }
}

#[cfg(test)]
impl Default for Clock {
    fn default() -> Self {
        use modular_runtime::types::OutputStruct;
        let mut outputs = ClockOutputs::default();
        outputs.set_all_lanes(1);
        outputs.make_f64_outputs(false);
        Self {
            outputs,
            state: ClockState::default(),
            params: ClockParams::default(),
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_start_stop_via_message() {
        let mut c = Clock::default();
        let sr = 48_000.0;

        let _ = c.on_clock_message(&ClockMessages::Stop);
        let phase_before = c.state.phase;
        for _ in 0..128 {
            c.update(sr);
        }
        assert!((c.state.phase - phase_before).abs() < 1e-9);

        // Start should reset and run.
        let _ = c.on_clock_message(&ClockMessages::Start);
        assert!((c.state.phase - 0.0).abs() < 1e-9);

        c.update(sr);
        assert!(c.state.phase > 0.0);
    }

    /// Helper: count how many trigger events (rising edges) beat_trigger has over a given number of samples
    fn count_beat_triggers(c: &mut Clock, sr: f32, samples: usize) -> usize {
        let mut count = 0;
        let mut was_high = false;
        for _ in 0..samples {
            c.update(sr);
            let is_high = c.outputs.beat_trigger == 5.0;
            if is_high && !was_high {
                count += 1;
            }
            was_high = is_high;
        }
        count
    }

    /// Helper: count how many trigger events (rising edges) bar_trigger has over a given number of samples
    fn count_bar_triggers(c: &mut Clock, sr: f32, samples: usize) -> usize {
        let mut count = 0;
        let mut was_high = false;
        for _ in 0..samples {
            c.update(sr);
            let is_high = c.outputs.bar_trigger == 5.0;
            if is_high && !was_high {
                count += 1;
            }
            was_high = is_high;
        }
        count
    }

    #[test]
    fn clock_bar_trigger_count_matches_time_sig() {
        let sr = 48_000.0;
        // Run 4 bars worth at 120 BPM in 3/4 time
        // 3/4: 3 quarter notes per bar = 1.5s per bar, 4 bars = 6s = 288000 samples
        let mut c = Clock::default();
        c.params.numerator = 3;
        c.params.denominator = 4;
        let _ = c.on_clock_message(&ClockMessages::Start);

        let bar_triggers = count_bar_triggers(&mut c, sr, 288_000 - 1);
        assert_eq!(
            bar_triggers, 4,
            "Should produce 4 bar triggers over 4 bars in 3/4"
        );
    }

    /// Helper to deserialize ClockParams from a serde_json::Value via deserr.
    fn deserialize_clock_params(json: serde_json::Value) -> ClockParams {
        deserr::deserialize::<ClockParams, _, modular_runtime::param_errors::ModuleParamErrors>(
            json,
        )
        .unwrap()
    }

    #[test]
    fn clock_beat_trigger_fires_once_per_beat_of_the_bar() {
        // At 120 BPM a quarter note lasts 24000 samples and an eighth 12000.
        for (numerator, denominator, bar_samples) in [
            (4, 4, 96_000),
            (3, 4, 72_000),
            (6, 8, 72_000),
            (7, 8, 84_000),
        ] {
            let mut c = Clock {
                params: deserialize_clock_params(serde_json::json!({
                    "tempo": 120,
                    "numerator": numerator,
                    "denominator": denominator,
                })),
                ..Clock::default()
            };
            let _ = c.on_clock_message(&ClockMessages::Start);
            // One sample short of the bar, so the next bar's first beat is not counted.
            let beats = count_beat_triggers(&mut c, 48_000.0, bar_samples - 1);
            assert_eq!(beats, numerator, "{numerator}/{denominator}");
        }
    }

    #[test]
    fn clock_required_params_rejected_when_missing() {
        // All params (tempo, numerator, denominator) are required
        let result = deserr::deserialize::<
            ClockParams,
            _,
            modular_runtime::param_errors::ModuleParamErrors,
        >(serde_json::json!({}));
        assert!(
            result.is_err(),
            "Empty JSON should fail: all clock params are required"
        );
    }

    #[test]
    fn clock_beat_trigger_resets_on_start() {
        let mut c = Clock::default();
        let sr = 48_000.0;

        // Advance partway through a bar
        for _ in 0..24_000 {
            c.update(sr);
        }

        // Start should reset beat phase
        let _ = c.on_clock_message(&ClockMessages::Start);
        assert!(
            (c.state.beat_phase - 0.0).abs() < 1e-9,
            "beat_phase should be reset on Start"
        );
    }

    #[test]
    fn clock_stop_clears_beat_trigger() {
        let mut c = Clock::default();
        let sr = 48_000.0;

        c.update(sr);
        let _ = c.on_clock_message(&ClockMessages::Stop);
        assert_eq!(
            c.outputs.beat_trigger, 0.0,
            "beat_trigger should be 0 after Stop"
        );
    }

    #[test]
    fn clock_beat_in_bar_output() {
        let mut c = Clock::default();
        let sr = 48_000.0;
        // 120 BPM, 4/4 time: one bar = 2 seconds = 96000 samples
        // Each beat = 24000 samples

        let _ = c.on_clock_message(&ClockMessages::Start);

        // First sample: beat_in_bar should be 0
        c.update(sr);
        assert_eq!(c.outputs.beat_in_bar, 0.0, "First sample should be beat 0");

        // Advance to halfway through beat 1 (sample 24000+12000=36000)
        for _ in 1..36_000 {
            c.update(sr);
        }
        assert_eq!(
            c.outputs.beat_in_bar, 1.0,
            "Should be on beat 1 at 36000 samples"
        );

        // Advance to beat 2 area
        for _ in 0..24_000 {
            c.update(sr);
        }
        assert_eq!(
            c.outputs.beat_in_bar, 2.0,
            "Should be on beat 2 at 60000 samples"
        );

        // Advance to beat 3 area
        for _ in 0..24_000 {
            c.update(sr);
        }
        assert_eq!(
            c.outputs.beat_in_bar, 3.0,
            "Should be on beat 3 at 84000 samples"
        );
    }

    #[test]
    fn clock_external_sync_overrides_phase() {
        let mut c = Clock::default();
        let sr = 48_000.0;

        // Advance clock to some non-zero phase
        for _ in 0..12_000 {
            c.update(sr);
        }
        let free_phase = c.state.phase;
        assert!(free_phase > 0.0);

        // Now sync to a specific phase externally
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.75,
            bpm: 140.0,
            ..Default::default()
        });
        c.update(sr);

        // Phase should be near 0.75 (the externally-set value), not free-running
        assert!(
            (c.state.phase - 0.75).abs() < 0.01,
            "Phase should be near 0.75 after external sync, got {}",
            c.state.phase
        );
    }

    #[test]
    fn clock_external_sync_generates_beat_triggers() {
        let mut c = Clock::default();
        let sr = 48_000.0;

        // Simulate Link driving the clock through one full bar
        // 120 BPM, 4/4 time = 96000 samples per bar
        let samples_per_bar = 96_000;
        let mut beat_triggers = 0;
        let mut was_high = false;

        for i in 0..samples_per_bar {
            let bar_phase = i as f64 / samples_per_bar as f64;
            c.sync_external_clock_impl(ExternalClockState {
                bar_phase,
                bpm: 120.0,
                ..Default::default()
            });
            c.update(sr);

            let is_high = c.outputs.beat_trigger == 5.0;
            if is_high && !was_high {
                beat_triggers += 1;
            }
            was_high = is_high;
        }

        assert_eq!(
            beat_triggers, 4,
            "External sync should generate 4 beat triggers per bar in 4/4, got {}",
            beat_triggers
        );
    }

    #[test]
    fn clock_external_sync_rewind_does_not_increment_loop_index() {
        // Reproduces the Link patch-update bug: the audio callback
        // speculatively advances ROOT_CLOCK across the whole block, then on an
        // immediate patch swap rewinds and re-syncs from an earlier slot. The
        // resulting tiny backward phase step must NOT be read as a bar wrap.
        let mut c = Clock::default();
        let sr = 48_000.0;

        // Land the clock in the upper half of the bar (simulating the block's
        // last speculatively-filled slot).
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.70,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        let loop_before = c.state.loop_index;

        // Re-sync from a phase a hair earlier in the same bar (the swap re-fill
        // restarting at slot 0). A backward step of a few samples is not a wrap.
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.6993,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);

        assert_eq!(
            c.state.loop_index, loop_before,
            "small backward phase step from a patch-swap re-fill must not increment loop_index"
        );
        assert_eq!(
            c.outputs.bar_trigger, 0.0,
            "a re-fill rewind must not fire a spurious bar trigger"
        );
    }

    #[test]
    fn clock_external_sync_genuine_wrap_increments_loop_index() {
        // Regression guard for the rewind fix: a real bar wrap (phase dropping
        // from ~1.0 back to ~0.0) must still advance loop_index exactly once.
        let mut c = Clock::default();
        let sr = 48_000.0;

        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.99,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        let loop_before = c.state.loop_index;

        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.01,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);

        assert_eq!(
            c.state.loop_index,
            loop_before + 1,
            "a genuine bar wrap must increment loop_index"
        );
    }

    #[test]
    fn clock_reset_loop_index_zeroes_bar_count_then_resumes() {
        // Mirrors a buffer switch applied under Link: the shared timeline keeps
        // driving the bar phase, but the incoming song's bar count restarts at
        // zero. Reset must not disturb the phase, and a later genuine wrap must
        // resume counting from one.
        let mut c = Clock::default();
        let sr = 48_000.0;

        // Drive one full bar wrap so loop_index lands on 1.
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.99,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.05,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        assert_eq!(c.state.loop_index, 1, "one wrap should advance loop_index");

        // Reset (as the apply does on a buffer switch under Link).
        c.reset_loop_index_impl();
        assert_eq!(c.state.loop_index, 0, "reset must zero the bar count");

        // Continuing forward in the same bar (no wrap) keeps it at zero — a
        // small forward step is not a wrap.
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.10,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        assert_eq!(
            c.state.loop_index, 0,
            "no wrap after reset must keep loop_index at zero"
        );
        assert_eq!(
            c.outputs.playhead.get_f64(0),
            0.10,
            "playhead must count no completed bars after reset"
        );

        // The next genuine wrap resumes counting from one.
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.99,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.02,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        assert_eq!(
            c.state.loop_index, 1,
            "first wrap after reset must count from one"
        );
    }

    #[test]
    fn clock_reset_loop_index_does_not_immediately_reincrement() {
        // Reproduces the exact apply-at-bar-boundary sequence under Link. The
        // swap is quantized to NextBar, so at the apply slot the clock has just
        // wrapped: loop_index was incremented and the internal phase sits just
        // past zero. The apply resets the bar count to zero, then the post-swap
        // eager-fill keeps syncing the *opening* of the new bar. Those tiny
        // forward steps must NOT be misread as another wrap — if they were, the
        // freshly-zeroed loop_index would pop straight back to 1, exposing the
        // clock's internal phase re-driving the bar count right after the reset.
        let mut c = Clock::default();
        let sr = 48_000.0;

        // 120 BPM, 4/4 → one bar is 96_000 samples, so the per-sample phase
        // step is ~1/96_000. Drive a genuine wrap into the new bar.
        let step = 1.0 / 96_000.0;
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 1.0 - step,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.0,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        assert_eq!(
            c.state.loop_index, 1,
            "the wrap should advance the bar count"
        );

        // Apply lands here: zero the bar count for the incoming song.
        c.reset_loop_index_impl();
        assert_eq!(c.state.loop_index, 0);

        // The swap-site eager-fill re-syncs the boundary slot itself (phase
        // ~0.0) right after the reset. Re-presenting the same boundary phase
        // must not be read as a fresh wrap.
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.0,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);
        assert_eq!(
            c.state.loop_index, 0,
            "re-syncing the boundary slot after reset must not re-increment"
        );

        // Post-swap re-fill: continue syncing the start of the new bar, one
        // sample at a time. None of these is a wrap, so the bar count must stay
        // pinned at zero. The genuine wrap above legitimately raised the bar
        // pulse, which holds for a few samples; what must NOT happen is a *new*
        // rising edge (a spurious wrap re-firing the trigger), so count rising
        // edges across the window and require zero.
        let mut was_high = c.outputs.bar_trigger == 5.0;
        let mut spurious_bar_edges = 0;
        for i in 1..2_000 {
            c.sync_external_clock_impl(ExternalClockState {
                bar_phase: i as f64 * step,
                bpm: 120.0,
                ..Default::default()
            });
            c.update(sr);
            assert_eq!(
                c.state.loop_index, 0,
                "loop_index must stay 0 across the new bar's opening (sample {i})"
            );
            assert_eq!(
                c.outputs.playhead.get_f64(0).floor(),
                0.0,
                "playhead must count no completed bars right after reset (sample {i})"
            );
            let is_high = c.outputs.bar_trigger == 5.0;
            if is_high && !was_high {
                spurious_bar_edges += 1;
            }
            was_high = is_high;
        }
        assert_eq!(
            spurious_bar_edges, 0,
            "no new bar trigger may fire after the reset within the same bar"
        );
    }

    #[test]
    fn clock_meter_change_reanchors_beat_grid_to_bar_phase() {
        use modular_runtime::types::PatchUpdateHandler;
        let mut c = Clock::default();
        let sr = 48_000.0;
        let _ = c.on_clock_message(&ClockMessages::Start);

        // 120 BPM 4/4: one bar = 96_000 samples. Land mid-bar at phase 0.6.
        for _ in 0..57_600 {
            c.update(sr);
        }
        assert!(
            (c.state.phase - 0.6).abs() < 1e-3,
            "expected bar phase ~0.6, got {}",
            c.state.phase
        );

        // A live meter edit reaches the running clock as fresh params with the
        // whole `state` carried over, then on_patch_update.
        c.params.numerator = 3;
        c.on_patch_update();

        // The PPQ accumulator is anchored to the bar phase under the new meter.
        let ppq_period = 1.0 / 36.0; // 12 PPQ × 3 quarter notes per 3/4 bar
        assert!(
            (c.state.ppq_phase - c.state.phase % ppq_period).abs() < 1e-12,
            "ppq_phase must be the bar phase folded into the PPQ grid"
        );

        // In 3/4 the beat grid sits at bar phases 0, 1/3, 2/3. Every beat
        // trigger over the next two bars must land on that grid, and beatInBar
        // must agree with the grid between triggers.
        let increment = 1.0 / 72_000.0; // per-sample phase step in 3/4
        let mut was_high = c.outputs.beat_trigger == 5.0;
        let mut edges = 0;
        for n in 1..=(2 * 72_000) {
            c.update(sr);
            let is_high = c.outputs.beat_trigger == 5.0;
            if is_high && !was_high {
                edges += 1;
                let phase = c.state.phase;
                let beats = phase * 3.0;
                assert!(
                    (beats - beats.round()).abs() / 3.0 < 2.0 * increment,
                    "beat trigger at bar phase {phase} is off the 3/4 beat grid"
                );
            }
            was_high = is_high;
            // Mid-beat probes (well clear of grid boundaries): beatInBar must
            // match the beat the bar phase sits in.
            if n % 4_800 == 2_400 {
                let expected = (c.state.phase * 3.0).floor() as f32;
                assert_eq!(
                    c.outputs.beat_in_bar, expected,
                    "beatInBar disagrees with the bar phase at sample {n}"
                );
            }
        }
        assert_eq!(edges, 6, "3/4 fires 3 beat triggers per bar over 2 bars");
    }

    #[test]
    fn clock_external_sync_clears_on_none() {
        let mut c = Clock::default();
        let sr = 48_000.0;

        // Sync externally
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.5,
            bpm: 120.0,
            ..Default::default()
        });
        c.update(sr);

        // Clear external sync
        c.clear_external_sync();
        let phase_before = c.state.phase;
        c.update(sr);

        // Should advance freely from where it was
        assert!(
            c.state.phase > phase_before,
            "Clock should free-run after clearing external sync"
        );
    }

    #[test]
    fn clock_tempo_output_reports_free_running_tempo() {
        let mut c = Clock::default();
        c.params.tempo = 137.5;
        c.update(48_000.0);
        assert_eq!(c.outputs.tempo, 137.5);
    }

    #[test]
    fn clock_bar_length_output_is_published_while_stopped() {
        let mut c = Clock::default();
        c.params.numerator = 6;
        c.params.denominator = 8;
        let _ = c.on_clock_message(&ClockMessages::Stop);
        c.update(48_000.0);
        assert_eq!(c.outputs.bar_length, 3.0);
    }

    #[test]
    fn clock_tempo_output_is_published_while_stopped() {
        // Tempo describes the transport's configuration, not its motion, so a
        // stopped clock still reports the tempo it would run at.
        let mut c = Clock::default();
        c.params.tempo = 90.0;
        let _ = c.on_clock_message(&ClockMessages::Stop);
        c.update(48_000.0);
        assert_eq!(c.outputs.tempo, 90.0);
    }

    #[test]
    fn clock_tempo_output_clamps_to_the_tempo_the_clock_runs_at() {
        // Phase math floors the tempo at 1 BPM; the output must not claim a rate
        // the clock is not actually advancing at.
        let mut c = Clock::default();
        c.params.tempo = 0.0;
        c.update(48_000.0);
        assert_eq!(c.outputs.tempo, 1.0);
    }

    #[test]
    fn clock_tempo_output_follows_external_sync() {
        let mut c = Clock::default();
        let sr = 48_000.0;

        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.25,
            bpm: 128.0,
            ..Default::default()
        });
        c.update(sr);
        assert_eq!(c.outputs.tempo, 128.0);

        // A peer tempo change is reflected on the very next synced sample.
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.26,
            bpm: 174.0,
            ..Default::default()
        });
        c.update(sr);
        assert_eq!(c.outputs.tempo, 174.0);
    }

    #[test]
    fn clock_tempo_output_holds_link_tempo_after_sync_clears() {
        // Disabling Link hands the transport back to the free-running path at the
        // tempo the session left it on, and the output tracks that handoff.
        let mut c = Clock::default();
        let sr = 48_000.0;

        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.5,
            bpm: 100.0,
            ..Default::default()
        });
        c.update(sr);

        c.clear_external_sync();
        c.update(sr);
        assert_eq!(c.outputs.tempo, 100.0);
    }

    #[test]
    fn clock_session_late_join_sets_bar_index_and_suppresses_spurious_mid_bar_triggers() {
        let mut c = Clock::default();
        let sr = 48_000.0;
        let _ = c.on_clock_message(&ClockMessages::Start);

        // Late-join mid-bar at bar 12, phase 0.45 in 3/4.
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.45,
            bpm: 138.0,
            bar_index: Some(12),
            time_signature: Some((3, 4)),
        });
        c.update(sr);

        assert_eq!(c.state.loop_index, 12);
        assert_eq!(c.outputs.tempo, 138.0);
        assert_eq!(c.outputs.bar_length, 3.0);
        assert_eq!(
            c.outputs.bar_trigger, 0.0,
            "mid-bar late join must not fire bar trigger"
        );
        assert_eq!(
            c.outputs.beat_trigger, 0.0,
            "mid-bar late join must not fire spurious frame-0 beat trigger"
        );
        assert_eq!(
            c.outputs.ppq_trigger, 0.0,
            "mid-bar late join must not fire spurious frame-0 ppq trigger"
        );
        assert!(
            (c.outputs.playhead.get_f64(0) - 12.45).abs() < 1e-6,
            "playhead should reflect absolute bar_index + bar_phase"
        );

        // Clearing external sync reverts to c.params (4/4) and re-anchors sub-phases cleanly.
        c.clear_external_sync();
        let ppq_period = 1.0 / 48.0;
        assert!(
            (c.state.ppq_phase - c.state.phase % ppq_period).abs() < 1e-12,
            "clear_external_sync must re-anchor ppq_phase"
        );
    }

    #[test]
    fn clock_session_downbeat_fires_bar_trigger_at_first_callback_jitter() {
        let mut c = Clock::default();
        let sr = 48_000.0;
        let _ = c.on_clock_message(&ClockMessages::Start);

        // First callback after scheduled Start lands slightly past 0.0 (e.g. 0.025).
        c.sync_external_clock_impl(ExternalClockState {
            bar_phase: 0.025,
            bpm: 120.0,
            bar_index: Some(0),
            time_signature: Some((4, 4)),
        });
        c.update(sr);
        assert_eq!(
            c.outputs.bar_trigger, 5.0,
            "bar 0 start near downbeat (< 0.1) must fire initial bar trigger"
        );
    }
}
