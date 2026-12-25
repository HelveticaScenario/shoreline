//! MIDI to CV converter module with polyphonic voice allocation.
//!
//! Converts MIDI note messages to pitch CV and gate signals with configurable
//! voice allocation modes following VCV Rack conventions.

use deserr::Deserr;
use modular_runtime::napi::Result;
use schemars::JsonSchema;
use serde::Serialize;

use super::control::Expression;
use super::holds::{Hold, Holds, Key, Pedals};
use modular_dsp_common::utils::{
    GATE_HIGH_VOLTAGE, GATE_LOW_VOLTAGE, TempGate, TempGateState, min_gate_samples,
};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PORT_MAX_LANES, PolyOutput};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::{
    DeviceName, MidiChannelPressure, MidiControl, MidiControlChange, MidiControlSource,
    MidiNoteOff, MidiNoteOn, MidiPitchBend, MidiPolyPressure,
};

/// Voice allocation mode for polyphonic operation
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserr, Serialize, JsonSchema, Connect)]
#[serde(rename_all = "lowercase")]
#[deserr(rename_all = lowercase)]
pub enum PolyMode {
    /// each new note takes the next voice in turn, so release tails ring on
    #[default]
    Rotate,
    /// a repeated note retriggers the voice already playing it, otherwise takes the next voice
    Reuse,
    /// each new note takes the lowest free voice
    Reset,
    /// MPE: each MIDI channel drives its own voice, with per-note bends and pressure
    Mpe,
}

/// Note priority for monophonic operation
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserr, Serialize, JsonSchema, Connect)]
#[serde(rename_all = "lowercase")]
#[deserr(rename_all = lowercase)]
pub enum MonoMode {
    /// the newest note you play takes over
    #[default]
    Last,
    /// the first held note keeps playing until you let go
    First,
    /// the lowest held note plays, for bass lines
    Lowest,
    /// the highest held note plays, for leads
    Highest,
}

/// State for a single voice
#[derive(Clone, Default)]
struct VoiceState {
    /// MIDI note number (0-127)
    note: u8,
    /// Velocity (0-127)
    velocity: u8,
    /// Gate state
    gate: bool,
    /// The voice's own wheels and pressure in MPE mode, or else the pressure on
    /// its key
    expression: Expression,
}

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct MidiCvParams {
    #[input("MIDI device to listen to; every device when unset")]
    #[deserr(default)]
    device: Option<String>,

    #[input("number of voices", range = (1, 64))]
    #[serde(default = "default_lanes")]
    #[deserr(default = default_lanes())]
    lanes: usize,

    #[input("MIDI channel to listen to; every channel when unset", range = (1, 16))]
    #[deserr(default)]
    channel: Option<u8>,

    #[input("how new notes are given to voices")]
    #[serde(default)]
    #[deserr(default)]
    poly_mode: PolyMode,

    #[input("which held note plays when `lanes` is 1")]
    #[serde(default)]
    #[deserr(default)]
    mono_mode: MonoMode,

    #[input("how far the pitch wheel bends, in semitones; 0 turns bending off")]
    #[serde(default = "default_pitch_bend_range")]
    #[deserr(default = default_pitch_bend_range())]
    pitch_bend_range: u8,
}

fn default_lanes() -> usize {
    1
}

fn default_pitch_bend_range() -> u8 {
    2
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct MidiCvOutputs {
    #[output("pitch", "pitch of the voice's note, including pitch bend", type = cv, default)]
    pitch: PolyOutput,
    #[output("gate", "high while the voice's note is held", type = gate)]
    gate: PolyOutput,
    #[output("velocity", "how hard the note was struck", type = cv, range = (0.0, 5.0))]
    velocity: PolyOutput,
    #[output("aftertouch", "pressure on the held keys, from channel or polyphonic aftertouch", type = cv, range = (0.0, 5.0))]
    aftertouch: PolyOutput,
    #[output("retrigger", "fires at the start of each new note, even when gate stays high", type = trig)]
    retrigger: PolyOutput,
    #[output("pitchWheel", "pitch wheel position: 0 centred, ±5 at either end", type = cv, range = (-5.0, 5.0))]
    pitch_wheel: PolyOutput,
    #[output("modWheel", "mod wheel (CC 1) position", type = cv, range = (0.0, 5.0))]
    mod_wheel: PolyOutput,
}

const MIDI_CV_DOCS: ModuleDocs = ModuleDocs {
    summary: "MIDI notes to pitch and gate",
    description: "Turns notes from a MIDI keyboard or controller into pitch, gate, velocity and \
                  expression voltages for playing a patch live. The keyboard button in the top \
                  bar plays the computer keyboard as the `Computer Keyboard` device. Set `lanes` \
                  above 1 for a polyphonic synth, one voice per lane, or leave it at 1 for a \
                  mono lead.",
    categories: &[ReferenceCategory::Midi],
    sections: &[],
    examples: &[
        DocExample {
            title: "Four-voice keyboard synth",
            code: r#"
                melody: $saw(midi := $midiCV({ lanes: 4 }))
                  .lpf(midi._velocity.range('c4', 'c7'), 1)
                  .amp($adsr(midi, { release: 0.4 }))
                  .track({ gain: 4.5 })
            "#,
        },
        DocExample {
            title: "Mono lead with a wide pitch bend",
            code: r#"
                melody: $pulse(lead := $midiCV({ pitchBendRange: 12 }))
                  .lpf(lead._modWheel.range('c4', 'c7'), 2)
                  .amp($adsr(lead))
            "#,
        },
    ],
};

#[module(
    name = "$midiCV", stereo = mono,
    docs = MIDI_CV_DOCS,
    lanes_param = "lanes",
    args(),
    patch_update
)]
pub struct MidiCv {
    outputs: MidiCvOutputs,
    params: MidiCvParams,
    state: MidiCvState,
    /// Per-voice state, one element per lane.
    lane_state: Box<[MidiCvLane]>,
}

/// Per-voice state (one element per lane).
#[derive(Clone, Default)]
struct MidiCvLane {
    voice: VoiceState,
    /// Retrigger pulse gate (multi-sample duration via TempGate).
    retrigger_gate: TempGate,
}

/// Module-level state for the MidiCv module.
struct MidiCvState {
    sample_rate: f32,

    /// Every strike held by its key or by a sustain pedal
    holds: Holds,

    /// Current rotation index for voice allocation
    rotate_index: usize,

    /// Every sustain pedal that is down
    pedals: Pedals,

    /// Wheels and pressure shared by every voice (for non-MPE mode)
    expression: Expression,
}

impl Default for MidiCvState {
    fn default() -> Self {
        Self {
            sample_rate: 48000.0,
            holds: Holds::default(),
            rotate_index: 0,
            pedals: Pedals::default(),
            expression: Expression::default(),
        }
    }
}

impl MidiCvParams {
    /// Whether to listen to a MIDI device and channel (counted from 0)
    fn hears(&self, device: Option<&DeviceName>, channel: u8) -> bool {
        super::hears(self.device.as_deref(), self.channel, device, channel)
    }
}

impl MidiCv {
    /// Convert MIDI note number to 1V/octave CV (0V = C4 = MIDI 60)
    fn note_to_cv(note: u8) -> f32 {
        (note as f32 - 60.0) / 12.0
    }

    /// Convert velocity (0-127) to voltage (0-5V)
    fn velocity_to_cv(velocity: u8) -> f32 {
        velocity as f32 / 127.0 * 5.0
    }

    /// Convert pitch bend to voltage offset based on range
    fn pitch_bend_to_cv(&self, pitch_bend: i16) -> f32 {
        if self.params.pitch_bend_range == 0 {
            return 0.0;
        }
        // pitch_bend is -8192 to 8191
        // Convert to semitones based on range, then to volts (1V/octave)
        let semitones = (pitch_bend as f32 / 8192.0) * self.params.pitch_bend_range as f32;
        semitones / 12.0
    }

    /// Find a free voice or steal one based on poly mode
    fn allocate_voice(&mut self, note: u8, midi_channel: u8) -> usize {
        let num_voices = self.params.lanes.clamp(1, PORT_MAX_LANES);

        match self.params.poly_mode {
            PolyMode::Mpe => {
                // In MPE mode, MIDI channel directly maps to voice
                // Channel 0 (master) typically maps to all voices, channels 1-15 map to voices 0-14
                if midi_channel == 0 {
                    0 // Master channel controls first voice
                } else {
                    ((midi_channel - 1) as usize).min(num_voices - 1)
                }
            }
            PolyMode::Reuse => {
                // First, try to find a voice already playing this note
                for i in 0..num_voices {
                    if self.lane_state[i].voice.gate && self.lane_state[i].voice.note == note {
                        return i;
                    }
                }
                // Fall through to rotate behavior
                self.allocate_voice_rotate(num_voices)
            }
            PolyMode::Reset => {
                // Always scan from 0, use first free voice
                for i in 0..num_voices {
                    if !self.lane_state[i].voice.gate {
                        return i;
                    }
                }
                // All busy: use last voice
                num_voices - 1
            }
            PolyMode::Rotate => self.allocate_voice_rotate(num_voices),
        }
    }

    fn allocate_voice_rotate(&mut self, num_voices: usize) -> usize {
        // Find next free voice starting from rotate_index
        for i in 0..num_voices {
            let idx = (self.state.rotate_index + i) % num_voices;
            if !self.lane_state[idx].voice.gate {
                self.state.rotate_index = (idx + 1) % num_voices;
                return idx;
            }
        }
        // All voices busy: steal from rotate_index
        let idx = self.state.rotate_index;
        self.state.rotate_index = (idx + 1) % num_voices;
        idx
    }

    /// Get the note to play in monophonic mode based on priority, with the
    /// velocity it was last struck at
    fn get_mono_note(&self) -> Option<(u8, u8)> {
        let pressed = || self.state.holds.pressed();
        let notes = || pressed().map(|hold| hold.key.note);
        let note = match self.params.mono_mode {
            MonoMode::Last => notes().next_back(),
            MonoMode::First => notes().next(),
            MonoMode::Lowest => notes().min(),
            MonoMode::Highest => notes().max(),
        }?;
        pressed()
            .rfind(|hold| hold.key.note == note)
            .map(|hold| (note, hold.velocity))
    }

    /// Take the strike `key` holds down off the list, to be ended, unless the
    /// sustain pedals of its channel hold it.
    fn lift(&mut self, key: &Key) -> Option<Hold> {
        if self.state.pedals.sustain(key.channel) {
            self.state.holds.park(key);
            return None;
        }
        self.state.holds.release(key)
    }

    /// Close the gate of the voice a strike played on, unless the voice has
    /// moved on to another note, or another strike holds the same note on it or
    /// can take it over. An MPE voice only plays its own channel.
    fn end_strike(&mut self, ended: &Hold) {
        let note = ended.key.note;
        let mpe = self.params.poly_mode == PolyMode::Mpe;
        if let Some(index) = ended.voice
            && let Some(lane) = self.lane_state.get_mut(index)
            && lane.voice.note == note
            && !self.state.holds.holds(index, note)
            && (mpe || !self.state.holds.hand_over(index, note))
        {
            lane.voice.gate = false;
        }
    }

    /// End every strike nothing holds: one left to a pedal that is up, or one
    /// whose release the params turn down. In mono a note still held takes over
    /// a silent voice.
    fn end_unheld_strikes(&mut self) {
        loop {
            let (params, pedals) = (&self.params, &self.state.pedals);
            let Some(ended) = self.state.holds.take_first(|hold| {
                !params.hears(hold.key.device.as_ref(), hold.key.channel)
                    || (hold.parked && !pedals.sustain(hold.key.channel))
            }) else {
                break;
            };
            self.end_strike(&ended);
        }
        if self.lane_state.len() == 1 && !self.lane_state[0].voice.gate {
            self.play_mono_note();
        }
    }

    /// Play the held note that has priority, retriggering unless it already
    /// sounds.
    fn play_mono_note(&mut self) {
        let Some((note, velocity)) = self.get_mono_note() else {
            return;
        };
        let lane = &mut self.lane_state[0];
        let should_retrigger = !lane.voice.gate || lane.voice.note != note;
        lane.voice.note = note;
        lane.voice.velocity = velocity;
        lane.voice.gate = true;
        if should_retrigger {
            lane.retrigger_gate.set_state(
                TempGateState::High,
                TempGateState::Low,
                min_gate_samples(self.state.sample_rate),
            );
        }
    }

    /// Handle MIDI note on message
    fn on_midi_note_on(&mut self, msg: &MidiNoteOn) -> Result<()> {
        if !self.params.hears(msg.device.as_ref(), msg.channel) {
            return Ok(());
        }

        let note = msg.note;
        let velocity = msg.velocity;
        let midi_channel = msg.channel;
        let key = Key {
            device: msg.device.clone(),
            channel: midi_channel,
            note,
        };
        // A key struck again before it came up ends its earlier strike, but only
        // once the new one sounds, so that the note carries on without a gap.
        let earlier = self.lift(&key);

        let num_voices = self.params.lanes.clamp(1, PORT_MAX_LANES);
        let voice_idx = if num_voices == 1 {
            0
        } else {
            let voice_idx = self.allocate_voice(note, midi_channel);
            self.state
                .holds
                .keep_voices(|voice, held| voice != voice_idx || held == note);
            voice_idx
        };
        let dropped = self.state.holds.strike(Hold {
            key,
            velocity,
            voice: Some(voice_idx),
            parked: false,
        });

        if num_voices == 1 {
            // Monophonic mode
            self.play_mono_note();
        } else {
            // Polyphonic mode
            let voice = &mut self.lane_state[voice_idx].voice;
            voice.note = note;
            voice.velocity = velocity;
            voice.gate = true;
            self.lane_state[voice_idx].retrigger_gate.set_state(
                TempGateState::High,
                TempGateState::Low,
                min_gate_samples(self.state.sample_rate),
            );
        }
        for ended in earlier.iter().chain(&dropped) {
            self.end_strike(ended);
        }

        Ok(())
    }

    /// Handle MIDI note off message
    fn on_midi_note_off(&mut self, msg: &MidiNoteOff) -> Result<()> {
        if !self.params.hears(msg.device.as_ref(), msg.channel) {
            return Ok(());
        }

        let key = Key {
            device: msg.device.clone(),
            channel: msg.channel,
            note: msg.note,
        };

        let Some(ended) = self.lift(&key) else {
            return Ok(());
        };
        match self.get_mono_note() {
            // In mono a note still held plays on or takes over
            Some((note, _)) if self.lane_state.len() == 1 => {
                if note != self.lane_state[0].voice.note {
                    self.play_mono_note();
                }
            }
            _ => self.end_strike(&ended),
        }

        Ok(())
    }

    /// The wheels and pressure that a message on `channel` moves: those of the
    /// voice the channel plays in MPE mode, or else the shared ones
    fn expression(&mut self, channel: u8) -> &mut Expression {
        if self.params.poly_mode == PolyMode::Mpe && channel > 0 {
            let index = usize::from(channel - 1).min(self.lane_state.len() - 1);
            &mut self.lane_state[index].voice.expression
        } else {
            &mut self.state.expression
        }
    }

    /// Return to rest every wheel and pressure last set by a control that `keep`
    /// turns down
    fn retain_expression(&mut self, keep: impl Fn(&MidiCvParams, &MidiControlSource) -> bool) {
        let keep = |by: &MidiControlSource| keep(&self.params, by);
        self.state.expression.retain(keep);
        for lane in &mut self.lane_state {
            lane.voice.expression.retain(keep);
        }
    }

    /// Handle MIDI CC message (for sustain pedal and mod wheel)
    fn on_midi_cc(&mut self, msg: &MidiControlChange) -> Result<()> {
        if !self.params.hears(msg.device.as_ref(), msg.channel) {
            return Ok(());
        }

        match msg.cc {
            1 => {
                // Mod wheel
                let wheel = &mut self.expression(msg.channel).mod_wheel;
                let control = MidiControl::ControlChange(1);
                wheel.set(msg.value, &msg.device, msg.channel, control);
            }
            64 => {
                // Sustain pedal
                self.state
                    .pedals
                    .set(msg.device.as_ref(), msg.channel, msg.value >= 64);
                self.end_unheld_strikes();
            }
            _ => {}
        }

        Ok(())
    }

    /// Handle MIDI pitch bend message
    fn on_midi_pitch_bend(&mut self, msg: &MidiPitchBend) -> Result<()> {
        if !self.params.hears(msg.device.as_ref(), msg.channel) {
            return Ok(());
        }

        let bend = &mut self.expression(msg.channel).pitch_wheel;
        bend.set(msg.value, &msg.device, msg.channel, MidiControl::PitchBend);

        Ok(())
    }

    /// Handle MIDI channel pressure message
    fn on_midi_channel_pressure(&mut self, msg: &MidiChannelPressure) -> Result<()> {
        if !self.params.hears(msg.device.as_ref(), msg.channel) {
            return Ok(());
        }

        let aftertouch = &mut self.expression(msg.channel).aftertouch;
        let control = MidiControl::ChannelPressure;
        aftertouch.set(msg.pressure, &msg.device, msg.channel, control);

        Ok(())
    }

    /// Handle MIDI polyphonic pressure message
    fn on_midi_poly_pressure(&mut self, msg: &MidiPolyPressure) -> Result<()> {
        if !self.params.hears(msg.device.as_ref(), msg.channel) {
            return Ok(());
        }

        let control = MidiControl::PolyPressure(msg.note);
        if msg.pressure == 0 {
            // A voice keeps the pressure of a key it no longer plays until that
            // key comes to rest.
            let source = MidiControlSource {
                device: msg.device.clone(),
                channel: msg.channel,
                control,
            };
            self.retain_expression(|_, by| *by != source);
        }

        // Find voice playing this note and update its aftertouch
        let key = Key {
            device: msg.device.clone(),
            channel: msg.channel,
            note: msg.note,
        };
        if let Some(index) = self.state.holds.voice_of(&key)
            && let Some(lane) = self.lane_state.get_mut(index)
            && lane.voice.gate
            && lane.voice.note == msg.note
        {
            lane.voice
                .expression
                .aftertouch
                .set(msg.pressure, &msg.device, msg.channel, control);
        }

        Ok(())
    }

    /// Handle a device going away with a control off rest
    fn on_midi_control_release(&mut self, source: &MidiControlSource) -> Result<()> {
        if source.control == MidiControl::ControlChange(64) {
            let device = source.device.as_ref();
            self.state.pedals.set(device, source.channel, false);
            self.end_unheld_strikes();
            return Ok(());
        }
        self.retain_expression(|_, by| by != source);
        Ok(())
    }

    /// Handle MIDI panic
    fn on_midi_panic(&mut self) -> Result<()> {
        self.state.holds.clear();
        self.state.pedals.clear();
        self.state.rotate_index = 0;
        self.state.expression = Expression::default();

        for i in 0..self.lane_state.len() {
            self.lane_state[i].voice = VoiceState::default();
            self.lane_state[i]
                .retrigger_gate
                .set_state(TempGateState::Low, TempGateState::Low, 0);
        }

        Ok(())
    }

    fn update(&mut self, sample_rate: f32) {
        self.state.sample_rate = sample_rate;

        let num_voices = self.lane_count();
        let mpe = self.params.poly_mode == PolyMode::Mpe;

        // Update outputs for each voice
        for i in 0..num_voices {
            let voice = &self.lane_state[i].voice;
            let expression = if mpe {
                &voice.expression
            } else {
                &self.state.expression
            };

            // Pitch CV
            let pitch_cv = Self::note_to_cv(voice.note);
            let pitch_bend_cv = self.pitch_bend_to_cv(expression.pitch_wheel.get());
            self.outputs.pitch.set(i, pitch_cv + pitch_bend_cv);

            // Gate
            self.outputs.gate.set(
                i,
                if voice.gate {
                    GATE_HIGH_VOLTAGE
                } else {
                    GATE_LOW_VOLTAGE
                },
            );

            // Velocity
            self.outputs
                .velocity
                .set(i, Self::velocity_to_cv(voice.velocity));

            // Aftertouch: the channel's, or the key's own where that is harder
            let key_pressure = voice.expression.aftertouch.get();
            let aftertouch = expression.aftertouch.get().max(key_pressure);
            self.outputs
                .aftertouch
                .set(i, aftertouch as f32 / 127.0 * 5.0);

            // Retrigger pulse
            self.outputs
                .retrigger
                .set(i, self.lane_state[i].retrigger_gate.process());

            // Pitch wheel (raw, unscaled, -5V to +5V)
            let pw = expression.pitch_wheel.get();
            self.outputs.pitch_wheel.set(i, pw as f32 / 8192.0 * 5.0);

            // Mod wheel
            let mw = expression.mod_wheel.get();
            self.outputs.mod_wheel.set(i, mw as f32 / 127.0 * 5.0);
        }
    }
}

message_handlers!(impl MidiCv {
    MidiNoteOn(m) => MidiCv::on_midi_note_on,
    MidiNoteOff(m) => MidiCv::on_midi_note_off,
    MidiCC(m) => MidiCv::on_midi_cc,
    MidiPitchBend(m) => MidiCv::on_midi_pitch_bend,
    MidiChannelPressure(m) => MidiCv::on_midi_channel_pressure,
    MidiPolyPressure(m) => MidiCv::on_midi_poly_pressure,
    MidiControlRelease(m) => MidiCv::on_midi_control_release,
    MidiPanic => MidiCv::on_midi_panic,
});

mod patch_edit;

#[cfg(test)]
mod voice_tests;

#[cfg(test)]
mod ensemble_tests;

#[cfg(test)]
mod release_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_note_to_cv() {
        // C4 = MIDI 60 = 0V
        assert!((MidiCv::note_to_cv(60) - 0.0).abs() < 0.001);
        // C5 = MIDI 72 = 1V
        assert!((MidiCv::note_to_cv(72) - 1.0).abs() < 0.001);
        // C3 = MIDI 48 = -1V
        assert!((MidiCv::note_to_cv(48) - (-1.0)).abs() < 0.001);
    }

    #[test]
    fn test_velocity_to_cv() {
        assert!((MidiCv::velocity_to_cv(0) - 0.0).abs() < 0.001);
        assert!((MidiCv::velocity_to_cv(127) - 5.0).abs() < 0.001);
        assert!((MidiCv::velocity_to_cv(64) - 2.52).abs() < 0.1);
    }
}
