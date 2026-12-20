//! MIDI input handling for the modular synthesizer.
//!
//! This module provides MIDI device enumeration, connection management,
//! and converts raw MIDI bytes to Message types for dispatch to DSP modules.
//! Supports multiple simultaneous MIDI device connections.
//! Messages are timestamped and sorted to ensure correct ordering.
//! Supports 14-bit CC messages (CC 0-31 MSB + CC 32-63 LSB).

mod devices;
mod parse;
mod song_ports;
mod song_tap;

pub(crate) use devices::wanted_devices;
use devices::{SongWants, plan_deferrals, plan_prunes, plan_reconnects};
use midir::{MidiInput, MidiInputConnection};
use modular_core::types::{DeviceName, Message, MidiNoteOff};
use parking_lot::Mutex;
use parse::{MidiParseState, parse_midi_message};
pub(crate) use song_tap::{SongMidiEvent, SongMidiKind, SongTap, TapBinding};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

/// Maximum MIDI messages buffered. Also the capacity of the audio thread's
/// drain scratch — the two vectors swap wholesale, and neither side ever
/// pushes past this bound, so neither ever grows.
pub(crate) const MIDI_BUFFER_SIZE: usize = 1024;

/// Whether a deviceless MIDI module opens every port. Windows lets one app
/// hold a port at a time, so there it hears only the devices modules name,
/// rather than taking every controller from other apps.
const OPENS_EVERY_PORT: bool = !cfg!(target_os = "windows");

/// The device the computer keyboard plays as. It has no port: the main thread
/// pushes its messages, so a patch naming it never opens or closes anything.
pub(crate) const KEYBOARD_DEVICE: &str = "Computer Keyboard";

/// `KEYBOARD_DEVICE` in lowercase, as song bindings match it.
const KEYBOARD_DEVICE_LOWER: &str = "computer keyboard";

/// A MIDI message with its timestamp (microseconds from midir)
#[derive(Debug, Clone)]
pub(crate) struct TimestampedMessage {
    /// Timestamp in microseconds (from midir callback)
    pub timestamp_us: u64,
    /// Arrival order within this manager. Tie-breaks equal timestamps so the
    /// audio thread's in-place unstable sort is still a total, deterministic
    /// order (e.g. a note-off and note-on landing on the same microsecond).
    pub seq: u64,
    /// The parsed MIDI message
    pub message: Message,
}

/// Information about a MIDI input port
#[derive(Debug, Clone)]
pub(crate) struct MidiPortInfo {
    pub name: String,
    pub index: usize,
}

/// Manages multiple MIDI input connections
pub(crate) struct MidiInputManager {
    /// Active connections keyed by device name
    connections: Mutex<HashMap<String, MidiInputConnection<()>>>,
    /// Shared parse state (messages, 14-bit CC and held-note tracking)
    parse_state: Arc<Mutex<MidiParseState>>,
    /// Device names we want to be connected to (for reconnection)
    desired_devices: Mutex<HashSet<String>>,
    /// Devices a patch update stopped referencing, mapped to the update_id whose
    /// application makes the close safe. Closing is deferred until that update is
    /// applied on the audio thread so the still-playing patch keeps the device
    /// until its swap. Pruned by `prune_disconnects`. (Opens are eager; only
    /// closes are deferred.)
    deferred_disconnects: Mutex<HashMap<String, u64>>,
    /// Whether the current patch has a deviceless MIDI module, which listens
    /// to every device, so every available port is opened where
    /// `OPENS_EVERY_PORT` allows.
    wants_all_devices: AtomicBool,
    /// Hands the song script the events its bindings listen to.
    song_tap: Arc<SongTap>,
    /// The ports the song's bindings keep open beside the patch's.
    song_wants: Mutex<SongWants>,
}

impl MidiInputManager {
    /// Create a new MIDI input manager
    pub(crate) fn new() -> Self {
        Self {
            connections: Mutex::new(HashMap::new()),
            parse_state: Arc::new(Mutex::new(MidiParseState::new())),
            desired_devices: Mutex::new(HashSet::new()),
            deferred_disconnects: Mutex::new(HashMap::new()),
            wants_all_devices: AtomicBool::new(false),
            song_tap: Arc::new(SongTap::new()),
            song_wants: Mutex::new(SongWants::default()),
        }
    }

    /// List available MIDI input ports
    pub(crate) fn list_ports() -> Vec<MidiPortInfo> {
        let midi_in = match MidiInput::new("modular-list") {
            Ok(m) => m,
            Err(_) => return Vec::new(),
        };

        midi_in
            .ports()
            .iter()
            .enumerate()
            .filter_map(|(index, port)| {
                midi_in
                    .port_name(port)
                    .ok()
                    .map(|name| MidiPortInfo { name, index })
            })
            .collect()
    }

    /// Connect to a MIDI input port by name.
    /// Returns Ok(true) if newly connected, Ok(false) if already connected.
    pub(crate) fn connect(&self, port_name: &str) -> Result<bool, String> {
        // Add to desired devices for reconnection
        self.desired_devices.lock().insert(port_name.to_string());
        // Cancel any pending deferred close — the device is wanted again.
        self.deferred_disconnects.lock().remove(port_name);

        // Check if already connected
        if self.connections.lock().contains_key(port_name) {
            return Ok(false);
        }

        self.connect_internal(port_name)?;
        Ok(true)
    }

    /// Internal connection logic
    fn connect_internal(&self, port_name: &str) -> Result<(), String> {
        let midi_in = MidiInput::new("shoreline")
            .map_err(|e| format!("Failed to create MIDI input: {}", e))?;

        // Find port by name
        let port = midi_in
            .ports()
            .into_iter()
            .find(|p| midi_in.port_name(p).ok().as_deref() == Some(port_name))
            .ok_or_else(|| format!("MIDI port '{}' not found", port_name))?;

        let parse_state = self.parse_state.clone();
        let song_tap = self.song_tap.clone();
        // Interned once per connection; per-message clones are refcount-only,
        // so dropping dispatched messages on the audio thread never frees heap.
        let device_name = DeviceName::intern(port_name);
        let device_lower = port_name.to_lowercase();

        let connection = midi_in
            .connect(
                &port,
                "modular-input",
                move |timestamp_us, data, _| {
                    // Before the buffer cap, so the song hears its controller
                    // even while no audio callback drains the buffer.
                    song_tap.offer(&device_lower, device_name.as_str(), data);
                    let mut state = parse_state.lock();
                    if state.messages.len() < MIDI_BUFFER_SIZE {
                        parse_midi_message(data, &device_name, timestamp_us, &mut state);
                    }
                },
                (),
            )
            .map_err(|e| format!("Failed to connect to MIDI port '{}': {}", port_name, e))?;

        self.connections
            .lock()
            .insert(port_name.to_string(), connection);
        println!("[MIDI] Connected to: {}", port_name);

        Ok(())
    }

    /// Disconnect from all MIDI inputs
    pub(crate) fn disconnect_all(&self) {
        self.wants_all_devices.store(false, Ordering::Relaxed);
        self.desired_devices.lock().clear();
        self.deferred_disconnects.lock().clear();
        let connections = std::mem::take(&mut *self.connections.lock());
        let mut closed: Vec<String> = Vec::new();
        for (name, _conn) in connections {
            println!("[MIDI] Disconnected from: {}", name);
            closed.push(name);
        }
        // All connections are torn down, so no more messages can arrive from
        // them and the synthesized offs are guaranteed to sort last.
        for name in &closed {
            self.push_note_offs_for_device(name);
        }
    }

    /// Synthesize note-offs for every note held on `device`, delivered through
    /// the pending-message queue — the same path real device messages take —
    /// so a closed device cannot leave notes latched in modules. Timestamped
    /// at the newest pending message so the offs sort after anything the
    /// device already queued. The song hears them too, as releases.
    fn push_note_offs_for_device(&self, device: &str) {
        let held = {
            let mut state = self.parse_state.lock();
            let Some(held) = state.held_notes.remove(device) else {
                return;
            };
            if held.is_empty() {
                return;
            }
            let timestamp_us = state.newest_timestamp();
            let device_name = DeviceName::intern(device);
            for &(channel, note) in &held {
                // The held-notes entry is already consumed, so these offs get
                // no retry: they go past the capacity cap even when a stalled
                // consumer has the buffer full.
                state.push_unchecked(
                    timestamp_us,
                    Message::MidiNoteOff(MidiNoteOff {
                        device: Some(device_name.clone()),
                        channel,
                        note,
                        velocity: 0,
                    }),
                );
            }
            held
        };
        let device_lower = device.to_lowercase();
        for (channel, note) in held {
            self.song_tap
                .offer(&device_lower, device, &[0x80 | channel, note, 0]);
        }
    }

    /// Get list of currently connected port names
    pub(crate) fn connected_ports(&self) -> Vec<String> {
        self.connections.lock().keys().cloned().collect()
    }

    /// Get the name of a single connected port (for backward compatibility)
    /// Returns the first connected port, or None if no ports are connected
    pub(crate) fn connected_port(&self) -> Option<String> {
        self.connections.lock().keys().next().cloned()
    }

    /// Update desired devices and sync connections for a patch update.
    ///
    /// Opens devices the patch needs eagerly (opening early is harmless — messages
    /// from a device no module yet references are simply not dispatched). Closing a
    /// device the patch dropped is DEFERRED: it is recorded in `deferred_disconnects`
    /// against `update_id` and only closed once that update is applied (see
    /// `prune_disconnects`), so the still-playing patch keeps its MIDI input until
    /// the queued swap actually lands.
    ///
    /// `wants_all_devices` marks a patch containing a deviceless MIDI module
    /// (which receives from every device): every available port is opened
    /// (see `OPENS_EVERY_PORT`), every open or previously desired device stays
    /// wanted, and no closes are scheduled.
    pub(crate) fn sync_devices(
        &self,
        device_names: &HashSet<String>,
        wants_all_devices: bool,
        update_id: u64,
    ) {
        self.wants_all_devices
            .store(wants_all_devices, Ordering::Relaxed);
        {
            let connected: HashSet<String> = self.connections.lock().keys().cloned().collect();
            let mut deferred = self.deferred_disconnects.lock();
            let mut desired = self.desired_devices.lock();
            plan_deferrals(
                &connected,
                device_names,
                wants_all_devices,
                update_id,
                &mut deferred,
                &mut desired,
            );
        }
        // Called with the locks released: `connect_internal` takes them again.
        self.try_reconnect();
    }

    /// Close devices whose deferred disconnect is now safe: the update that
    /// stopped referencing them has been applied (`uid <= applied_update_id`) and
    /// neither the current patch nor the song wants them. Runs on the main thread.
    pub(crate) fn prune_disconnects(&self, applied_update_id: u64) {
        let to_close = {
            let mut deferred = self.deferred_disconnects.lock();
            let desired = self.desired_devices.lock();
            let song = self.song_wants.lock();
            plan_prunes(&mut deferred, &desired, applied_update_id, &song)
        };
        self.close_ports(&to_close, "deferred close applied");
    }

    /// Close `names` and release their held notes, including those of a
    /// device whose connection had already vanished (unplugged before the
    /// close). Handles are removed under the `connections` lock but dropped
    /// after it is released: dropping a `MidiInputConnection` tears down the
    /// port and can block, so it must not happen while holding the lock.
    fn close_ports(&self, names: &[String], reason: &str) {
        if names.is_empty() {
            return;
        }
        let mut doomed: Vec<(&String, MidiInputConnection<()>)> = Vec::new();
        {
            let mut connections = self.connections.lock();
            for name in names {
                if let Some(conn) = connections.remove(name) {
                    doomed.push((name, conn));
                }
            }
        }
        // Connections drop here, with no manager lock held.
        for (name, _conn) in doomed {
            println!("[MIDI] Disconnected from: {name} ({reason})");
        }
        for name in names {
            self.push_note_offs_for_device(name);
        }
    }

    /// Queue raw MIDI bytes played on the computer keyboard. They take the
    /// newest pending timestamp, so they sort after anything already queued.
    pub(crate) fn push_keyboard(&self, data: &[u8]) {
        self.song_tap
            .offer(KEYBOARD_DEVICE_LOWER, KEYBOARD_DEVICE, data);
        let device = DeviceName::intern(KEYBOARD_DEVICE);
        let mut state = self.parse_state.lock();
        let timestamp_us = state.newest_timestamp();
        parse_midi_message(data, &device, timestamp_us, &mut state);
    }

    /// Open available ports the patch or the song wants that aren't
    /// connected: the devices the patch names, or every port while it has a
    /// deviceless module, and those the song's bindings match. A port that
    /// fails to open is tried again on the next call, silently. Call this
    /// periodically to pick up hot-plugged devices.
    pub(crate) fn try_reconnect(&self) {
        let wants_all_devices = OPENS_EVERY_PORT && self.wants_all_devices.load(Ordering::Relaxed);
        let song = self.song_wants.lock().clone();
        if !wants_all_devices && song.is_empty() && self.desired_devices.lock().is_empty() {
            return;
        }
        let available: Vec<String> = Self::list_ports().into_iter().map(|p| p.name).collect();
        let to_open = {
            let connected: HashSet<String> = self.connections.lock().keys().cloned().collect();
            let desired = self.desired_devices.lock();
            plan_reconnects(&available, &connected, &desired, wants_all_devices, &song)
        };

        for name in to_open {
            // Two ports can share a name; the first one opened takes it.
            if self.connections.lock().contains_key(&name) {
                continue;
            }
            if self.connect_internal(&name).is_ok() && wants_all_devices {
                self.desired_devices.lock().insert(name);
            }
        }
    }

    /// Move all pending messages into `out` (which must be empty) by swapping
    /// the two backing buffers, so the caller — the audio thread — never
    /// allocates. Messages from multiple devices arrive interleaved; the caller
    /// sorts by `(timestamp_us, seq)` for correct temporal order. Uses
    /// `try_lock` so a MIDI-thread writer never blocks the audio thread; on
    /// contention the messages simply wait for the next poll.
    pub(crate) fn take_messages_into(&self, out: &mut Vec<TimestampedMessage>) {
        debug_assert!(out.is_empty());
        if let Some(mut state) = self.parse_state.try_lock() {
            std::mem::swap(&mut state.messages, out);
        }
    }
}

impl Default for MidiInputManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests;
