//! Raw MIDI byte parsing and the shared parse state it feeds: the pending
//! message queue, 14-bit CC MSB tracking, and what is held on each device.

use super::held::Held;
use super::movements::{keep_latest, movement};
use super::{MIDI_BUFFER_SIZE, TimestampedMessage};
use modular_core::types::{
    DeviceName, Message, MidiChannelPressure, MidiControlChange, MidiControlChange14Bit,
    MidiControlSource, MidiNoteOff, MidiNoteOn, MidiPitchBend, MidiPolyPressure,
};
use std::collections::HashMap;

/// The 14-bit CC MSB values of one device
#[derive(Debug, Default)]
struct MidiCcState {
    /// MSB values waiting for LSB: [channel][cc] -> msb_value
    /// Only CC 0-31 can have MSB (their LSB is CC 32-63)
    msb_values: [[Option<u8>; 32]; 16],
}

impl MidiCcState {
    /// Store MSB value for later combination with LSB
    fn set_msb(&mut self, channel: u8, cc: u8, value: u8) {
        if cc < 32 && channel < 16 {
            self.msb_values[channel as usize][cc as usize] = Some(value);
        }
    }

    /// Take the stored MSB value for a given channel/cc, if any
    fn take_msb(&mut self, channel: u8, cc_msb: u8) -> Option<u8> {
        if cc_msb < 32 && channel < 16 {
            self.msb_values[channel as usize][cc_msb as usize].take()
        } else {
            None
        }
    }
}

/// What a device left unfinished: 14-bit CCs half read, and what is held on it.
#[derive(Debug, Default)]
pub(super) struct DeviceState {
    cc: MidiCcState,
    pub(super) held: Held,
}

/// Shared state for MIDI parsing across callbacks
pub(super) struct MidiParseState {
    /// Pending messages with timestamps
    pub(super) messages: Vec<TimestampedMessage>,
    /// Next value for [`TimestampedMessage::seq`]
    next_seq: u64,
    /// What each device left unfinished, dropped when it closes or its player
    /// leaves the session.
    pub(super) devices: HashMap<DeviceName, DeviceState>,
    /// The number each peer plays under. None is given out twice.
    peers: HashMap<String, u32>,
    last_peer: u32,
}

impl MidiParseState {
    pub(super) fn new() -> Self {
        Self {
            messages: Vec::with_capacity(MIDI_BUFFER_SIZE),
            next_seq: 0,
            devices: HashMap::new(),
            peers: HashMap::new(),
            last_peer: 0,
        }
    }

    /// Queue a parsed message, or drop it and return false if the buffer is at
    /// capacity. One packet can produce two messages (the 14-bit CC path), so
    /// the cap is checked for each.
    pub(super) fn push(&mut self, timestamp_us: u64, message: Message) -> bool {
        if self.messages.len() >= MIDI_BUFFER_SIZE {
            return false;
        }
        self.push_unchecked(timestamp_us, message);
        true
    }

    /// Queue a message bypassing the capacity cap. Reserved for messages that
    /// let go of something held: dropping one could leave a note latched with
    /// nothing left to release it. The overage is bounded by what is held,
    /// since only a message queued under the cap can hold anything, and any
    /// growth allocates on the thread that pushes — the audio thread only ever
    /// swaps the buffer out, so it never reallocates or frees it.
    fn push_unchecked(&mut self, timestamp_us: u64, message: Message) {
        let seq = self.next_seq;
        self.next_seq += 1;
        self.messages.push(TimestampedMessage {
            timestamp_us,
            seq,
            message,
        });
    }

    /// The newest timestamp among pending messages, or 0 when none are.
    pub(super) fn newest_timestamp(&self) -> u64 {
        self.messages
            .iter()
            .map(|m| m.timestamp_us)
            .max()
            .unwrap_or(0)
    }

    /// The number that `peer_id` plays under.
    pub(super) fn peer(&mut self, peer_id: &str) -> u32 {
        *self.peers.entry(peer_id.to_string()).or_insert_with(|| {
            self.last_peer += 1;
            self.last_peer
        })
    }

    pub(super) fn device(&mut self, device: &DeviceName) -> &mut DeviceState {
        self.devices.entry(device.clone()).or_default()
    }

    /// Let go of everything held on `device`, after whatever is already queued.
    pub(super) fn release(&mut self, device: &DeviceName) {
        let Some(DeviceState { held, .. }) = self.devices.remove(device) else {
            return;
        };
        let timestamp_us = self.newest_timestamp();
        for (channel, note) in held.notes {
            let note_off = Message::MidiNoteOff(MidiNoteOff {
                device: Some(device.clone()),
                channel,
                note,
                velocity: 0,
            });
            self.push_unchecked(timestamp_us, note_off);
        }
        for (channel, control) in held.controls {
            let release = Message::MidiControlRelease(MidiControlSource {
                device: Some(device.clone()),
                channel,
                control,
            });
            self.push_unchecked(timestamp_us, release);
        }
    }

    /// Let go of everything a peer holds, or everything all of them hold.
    pub(super) fn release_peer(&mut self, peer_id: Option<&str>) {
        let gone: Vec<u32> = match peer_id {
            Some(id) => self.peers.remove(id).into_iter().collect(),
            None => self.peers.drain().map(|(_, player)| player).collect(),
        };
        let devices: Vec<DeviceName> = self
            .devices
            .keys()
            .filter(|device| gone.contains(&device.player()))
            .cloned()
            .collect();
        for device in &devices {
            self.release(device);
        }
    }

    /// Drop queued movements that a later one of the same control replaces.
    /// The callback delivers the whole queue at once, so nobody hears them.
    pub(super) fn drop_replaced_movements(&mut self) {
        keep_latest(&mut self.messages, |queued| movement(&queued.message));
    }
}

/// Parse raw MIDI bytes and add messages to state.
/// Handles 14-bit CC by tracking MSB (CC 0-31) and combining with LSB (CC 32-63).
pub(super) fn parse_midi_message(
    data: &[u8],
    device: &DeviceName,
    timestamp_us: u64,
    state: &mut MidiParseState,
) {
    if data.is_empty() {
        return;
    }

    let status_byte = data[0];

    // Skip system messages (0xF0-0xFF)
    if status_byte >= 0xF0 {
        return;
    }

    let channel = status_byte & 0x0F;
    let status = status_byte & 0xF0;
    let data1 = data.get(1).copied().unwrap_or(0);
    let data2 = data.get(2).copied().unwrap_or(0);
    let device_opt = Some(device.clone());

    let message = match status {
        0x90 if data2 > 0 => {
            let note_on = Message::MidiNoteOn(MidiNoteOn {
                device: device_opt,
                channel,
                note: data1,
                velocity: data2,
            });
            if state.push(timestamp_us, note_on) {
                state.device(device).held.notes.insert((channel, data1));
            }
            return;
        }
        0x80 | 0x90 => {
            // Note Off (or Note On with velocity 0), which only ends a note
            // that is held
            if state.device(device).held.notes.remove(&(channel, data1)) {
                let note_off = Message::MidiNoteOff(MidiNoteOff {
                    device: device_opt,
                    channel,
                    note: data1,
                    velocity: data2,
                });
                state.push_unchecked(timestamp_us, note_off);
            }
            return;
        }
        0xB0 => {
            // Control Change - handle 14-bit CC
            let cc = data1;
            let value = data2;
            let cc_state = &mut state.device(device).cc;

            if cc < 32 {
                // MSB for 14-bit CC (CC 0-31)
                // Store MSB and emit regular 7-bit CC message
                // The 14-bit message will be emitted when LSB arrives
                cc_state.set_msb(channel, cc, value);
                Some(Message::MidiCC(MidiControlChange {
                    device: device_opt,
                    channel,
                    cc,
                    value,
                }))
            } else if cc < 64 {
                // LSB for 14-bit CC (CC 32-63)
                // Check if we have a stored MSB
                let cc_msb = cc - 32;
                if let Some(msb) = cc_state.take_msb(channel, cc_msb) {
                    // Combine MSB and LSB into 14-bit value
                    let value_14bit = ((msb as u16) << 7) | (value as u16);
                    // Emit both the regular LSB CC message and the 14-bit message
                    state.push(
                        timestamp_us,
                        Message::MidiCC(MidiControlChange {
                            device: device_opt.clone(),
                            channel,
                            cc,
                            value,
                        }),
                    );
                    Some(Message::MidiCC14Bit(MidiControlChange14Bit {
                        device: device_opt,
                        channel,
                        cc: cc_msb,
                        value: value_14bit,
                    }))
                } else {
                    // No MSB stored, just emit regular CC
                    Some(Message::MidiCC(MidiControlChange {
                        device: device_opt,
                        channel,
                        cc,
                        value,
                    }))
                }
            } else {
                // Regular CC (64-127)
                Some(Message::MidiCC(MidiControlChange {
                    device: device_opt,
                    channel,
                    cc,
                    value,
                }))
            }
        }
        0xE0 => {
            // Pitch Bend
            let value = (((data2 as u16) << 7) | (data1 as u16)) as i16 - 8192;
            Some(Message::MidiPitchBend(MidiPitchBend {
                device: device_opt,
                channel,
                value,
            }))
        }
        0xD0 => {
            // Channel Pressure (Aftertouch)
            Some(Message::MidiChannelPressure(MidiChannelPressure {
                device: device_opt,
                channel,
                pressure: data1,
            }))
        }
        0xA0 => {
            // Polyphonic Key Pressure
            Some(Message::MidiPolyPressure(MidiPolyPressure {
                device: device_opt,
                channel,
                note: data1,
                pressure: data2,
            }))
        }
        _ => None,
    };

    if let Some(msg) = message {
        let data = [status_byte, data1, data2];
        if state.device(device).held.returns_to_rest(data) {
            state.push_unchecked(timestamp_us, msg);
        } else if !state.push(timestamp_us, msg) {
            return;
        }
        state.device(device).held.move_control(data);
    }
}
