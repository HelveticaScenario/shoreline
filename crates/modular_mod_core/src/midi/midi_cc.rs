//! MIDI CC (Control Change) to CV converter module.
//!
//! Converts MIDI CC messages to control voltage signals.
//! Supports both 7-bit (standard) and 14-bit (high-resolution) CC.

use deserr::Deserr;
use modular_runtime::napi::Result;
use schemars::JsonSchema;

use super::control::Controlled;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::{
    DeviceName, MidiControl, MidiControlChange, MidiControlChange14Bit, MidiControlSource,
};

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct MidiCcParams {
    #[input("MIDI device to listen to; every device when unset")]
    #[deserr(default)]
    device: Option<String>,

    #[input("controller number to follow; 0–31 in high-resolution mode", range = (0, 127))]
    cc: u8,

    #[input("MIDI channel to listen to; every channel when unset", range = (1, 16))]
    #[deserr(default)]
    channel: Option<u8>,

    #[input("glide time between controller values, in milliseconds; 0 jumps instantly", range = (0.0, ..))]
    #[serde(default)]
    #[deserr(default)]
    smoothing_ms: f32,

    #[input("read 14-bit controllers, pairing CC 0–31 with CC 32–63 for finer steps")]
    #[serde(default)]
    #[deserr(default)]
    high_resolution: bool,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct MidiCcOutputs {
    #[output("output", "the controller's value: 0 at its minimum, 5 at its maximum", type = cv, default, range = (0.0, 5.0))]
    output: f32,
}

/// State for the MidiCc module.
#[derive(Default)]
struct MidiCcState {
    /// Current CC value (normalized 0.0-1.0, supports both 7-bit and 14-bit)
    current_value: Controlled<f32>,
    /// Smoothed output value
    smoothed_value: f32,
}

const MIDI_CC_DOCS: ModuleDocs = ModuleDocs {
    summary: "MIDI controller to voltage",
    description: "Follows one knob, fader or wheel on a MIDI controller as a 0–5 V control \
                  voltage, for playing any param of a patch by hand.",
    categories: &[ReferenceCategory::Midi],
    sections: &[],
    examples: &[DocExample {
        title: "Mod wheel filter sweep",
        code: r#"
            const wheel = $midiCC({ cc: 1, smoothingMs: 10 })
            bass: $saw('c2').lpf(wheel.range('c3', 'c7'), 2)
        "#,
    }],
};

#[module(name = "$midiCC", stereo = mono, docs = MIDI_CC_DOCS, args())]
pub struct MidiCc {
    outputs: MidiCcOutputs,
    params: MidiCcParams,
    state: MidiCcState,
}

impl MidiCcParams {
    fn hears(&self, device: Option<&DeviceName>, channel: u8) -> bool {
        super::hears(self.device.as_deref(), self.channel, device, channel)
    }
}

impl MidiCc {
    fn set_value(&mut self, value: f32, device: &Option<DeviceName>, channel: u8) {
        let control = MidiControl::ControlChange(self.params.cc);
        self.state
            .current_value
            .set(value, device, channel, control);
    }

    /// Handle a device going away with a controller off rest
    fn on_midi_control_release(&mut self, source: &MidiControlSource) -> Result<()> {
        self.state.current_value.retain(|by| by != source);
        Ok(())
    }

    /// Handle 7-bit MIDI CC message
    fn on_midi_cc(&mut self, msg: &MidiControlChange) -> Result<()> {
        // Skip 7-bit messages if in high-resolution mode (we'll use 14-bit instead)
        if self.params.high_resolution {
            return Ok(());
        }

        if msg.cc == self.params.cc && self.params.hears(msg.device.as_ref(), msg.channel) {
            // Normalize 7-bit value (0-127) to 0.0-1.0
            self.set_value(msg.value as f32 / 127.0, &msg.device, msg.channel);
        }
        Ok(())
    }

    /// Handle 14-bit MIDI CC message
    fn on_midi_cc_14bit(&mut self, msg: &MidiControlChange14Bit) -> Result<()> {
        // Only process if in high-resolution mode
        if !self.params.high_resolution {
            return Ok(());
        }

        if msg.cc == self.params.cc && self.params.hears(msg.device.as_ref(), msg.channel) {
            // Normalize 14-bit value (0-16383) to 0.0-1.0
            // Note: max useful value is 127*128=16256 (MSB=127, LSB=0)
            // but we normalize to full 14-bit range for simplicity
            self.set_value(msg.value as f32 / 16383.0, &msg.device, msg.channel);
        }
        Ok(())
    }

    fn update(&mut self, sample_rate: f32) {
        // Calculate target voltage from normalized value
        let target = self.state.current_value.get() * 5.0;

        // Apply smoothing
        if self.params.smoothing_ms > 0.0 {
            let smoothing_samples = self.params.smoothing_ms * sample_rate / 1000.0;
            let alpha = 1.0 / smoothing_samples.max(1.0);
            self.state.smoothed_value += (target - self.state.smoothed_value) * alpha;
        } else {
            self.state.smoothed_value = target;
        }

        self.outputs.output = self.state.smoothed_value;
    }
}

message_handlers!(impl MidiCc {
    MidiCC(m) => MidiCc::on_midi_cc,
    MidiCC14Bit(m) => MidiCc::on_midi_cc_14bit,
    MidiControlRelease(m) => MidiCc::on_midi_control_release,
});

#[cfg(test)]
mod tests {
    use super::*;

    fn follow(high_resolution: bool) -> MidiCc {
        MidiCc {
            outputs: MidiCcOutputs::default(),
            params: MidiCcParams {
                device: None,
                cc: 1,
                channel: None,
                smoothing_ms: 0.0,
                high_resolution,
            },
            state: MidiCcState::default(),
            _block_index: Default::default(),
            _channels: 1,
            _lane_count: 1,
            _connected: Default::default(),
        }
    }

    #[test]
    fn it_follows_only_its_own_controller() {
        let mut wheel = follow(false);
        wheel.params.device = Some("Launchkey".to_string());
        wheel.params.channel = Some(2);
        // Channels count from 0 in a message and from 1 in a patch.
        for (name, channel, cc, value) in [
            ("Launchkey", 1, 1, 1.0),
            ("Keystep", 1, 1, 0.0),
            ("Launchkey", 2, 1, 0.0),
            ("Launchkey", 1, 2, 0.0),
        ] {
            wheel.state = MidiCcState::default();
            wheel
                .on_midi_cc(&MidiControlChange {
                    device: Some(DeviceName::intern(name)),
                    channel,
                    cc,
                    value: 127,
                })
                .unwrap();
            assert_eq!(wheel.state.current_value.get(), value, "{name} {channel}");
        }
    }

    #[test]
    fn a_device_that_goes_away_rests_only_what_it_set_last() {
        for high_resolution in [false, true] {
            let mut wheel = follow(high_resolution);
            for (name, value) in [("Launchkey", 10), ("Keystep", 127)] {
                let device = Some(DeviceName::intern(name));
                let channel = 0;
                wheel
                    .on_midi_cc(&MidiControlChange {
                        device: device.clone(),
                        channel,
                        cc: 1,
                        value,
                    })
                    .unwrap();
                wheel
                    .on_midi_cc_14bit(&MidiControlChange14Bit {
                        device,
                        channel,
                        cc: 1,
                        value: u16::from(value) << 7 | 0x7F,
                    })
                    .unwrap();
            }
            for (name, value) in [("Launchkey", 1.0), ("Keystep", 0.0)] {
                let source = MidiControlSource {
                    device: Some(DeviceName::intern(name)),
                    channel: 0,
                    control: MidiControl::ControlChange(1),
                };
                wheel.on_midi_control_release(&source).unwrap();
                assert_eq!(wheel.state.current_value.get(), value);
            }
        }
    }
}
