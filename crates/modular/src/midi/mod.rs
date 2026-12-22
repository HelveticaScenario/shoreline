//! MIDI input handling for the modular synthesizer.
//!
//! This module provides MIDI device enumeration, connection management,
//! and converts raw MIDI bytes to Message types for dispatch to DSP modules.
//! Supports multiple simultaneous MIDI device connections.
//! Messages are timestamped and sorted to ensure correct ordering.
//! Supports 14-bit CC messages (CC 0-31 MSB + CC 32-63 LSB).

mod capture;
mod devices;
mod held;
mod parse;
mod peers;

use capture::MidiCapture;
pub(crate) use devices::wanted_devices;
use devices::{plan_deferrals, plan_prunes, plan_reconnects, plan_unplugged};
use held::Player;
use midir::{MidiInput, MidiInputConnection};
use modular_core::types::{DeviceName, Message};
use parking_lot::Mutex;
use parse::{MidiParseState, parse_midi_message};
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
    /// The system's id for the port, which no other port shares
    pub id: String,
    pub index: usize,
}

/// A connection to a port, closed when dropped
struct OpenPort {
    id: String,
    _connection: MidiInputConnection<()>,
}

/// Manages multiple MIDI input connections
pub(crate) struct MidiInputManager {
    /// Active connections keyed by device name
    connections: Mutex<HashMap<String, OpenPort>>,
    /// Shared parse state (messages, 14-bit CC and held-input tracking)
    parse_state: Arc<Mutex<MidiParseState>>,
    /// What this computer's devices play, for the other people in a session
    capture: Arc<Mutex<MidiCapture>>,
    /// Every device name the network has brought, which stays interned
    peer_device_names: Mutex<HashSet<String>>,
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
}

impl MidiInputManager {
    /// Create a new MIDI input manager
    pub(crate) fn new() -> Self {
        Self {
            connections: Mutex::new(HashMap::new()),
            parse_state: Arc::new(Mutex::new(MidiParseState::new())),
            capture: Arc::default(),
            peer_device_names: Mutex::default(),
            desired_devices: Mutex::new(HashSet::new()),
            deferred_disconnects: Mutex::new(HashMap::new()),
            wants_all_devices: AtomicBool::new(false),
        }
    }

    /// List available MIDI input ports, or `None` when the system cannot say
    pub(crate) fn list_ports() -> Option<Vec<MidiPortInfo>> {
        let midi_in = MidiInput::new("modular-list").ok()?;
        let ports = midi_in
            .ports()
            .iter()
            .enumerate()
            .filter_map(|(index, port)| {
                midi_in.port_name(port).ok().map(|name| MidiPortInfo {
                    name,
                    id: port.id(),
                    index,
                })
            })
            .collect();
        Some(ports)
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
        let capture = self.capture.clone();
        // Interned once per connection; per-message clones are refcount-only,
        // so dropping dispatched messages on the audio thread never frees heap.
        let device_name = DeviceName::intern(port_name);

        let connection = midi_in
            .connect(
                &port,
                "modular-input",
                move |timestamp_us, data, _| {
                    capture.lock().record(data, &device_name);
                    let mut state = parse_state.lock();
                    parse_midi_message(
                        data,
                        &Player::Local,
                        &device_name,
                        timestamp_us,
                        &mut state,
                    );
                },
                (),
            )
            .map_err(|e| format!("Failed to connect to MIDI port '{}': {}", port_name, e))?;

        self.connections.lock().insert(
            port_name.to_string(),
            OpenPort {
                id: port.id(),
                _connection: connection,
            },
        );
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
        // them and the synthesized releases are guaranteed to sort last.
        for name in &closed {
            self.release_device(name);
        }
    }

    /// Let go of the notes and controls held on `device`, delivered through
    /// the pending-message queue — the same path real device messages take —
    /// so a closed device cannot leave notes latched in modules, here or on
    /// the other computers in a session. Timestamped at the newest pending
    /// message so the releases sort after anything the device already queued.
    fn release_device(&self, device: &str) {
        let releases = self.parse_state.lock().release(&Player::Local, device);
        if releases.is_empty() {
            return;
        }
        let name = DeviceName::intern(device);
        let mut capture = self.capture.lock();
        for data in &releases {
            capture.record(data, &name);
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
    /// they are not wanted by the current patch. Runs on the main thread.
    /// Handles are removed under the `connections` lock but dropped after it is
    /// released — dropping a `MidiInputConnection` tears down the port and can
    /// block, so it must not happen while holding the lock.
    pub(crate) fn prune_disconnects(&self, applied_update_id: u64) {
        let to_close = {
            let mut deferred = self.deferred_disconnects.lock();
            let desired = self.desired_devices.lock();
            plan_prunes(&mut deferred, &desired, applied_update_id)
        };
        if to_close.is_empty() {
            return;
        }

        let mut doomed: Vec<(String, OpenPort)> = Vec::new();
        {
            let mut connections = self.connections.lock();
            for name in &to_close {
                if let Some(conn) = connections.remove(name) {
                    doomed.push((name.clone(), conn));
                }
            }
        }
        // Connections drop here, with no manager lock held.
        for (name, _conn) in doomed {
            println!(
                "[MIDI] Disconnected from: {} (deferred close applied)",
                name
            );
        }
        // Let go of what is held on every pruned device, including ones whose
        // connection had already vanished (e.g. unplugged before the prune).
        for name in &to_close {
            self.release_device(name);
        }
    }

    /// Queue raw MIDI bytes played on the computer keyboard. They take the
    /// newest pending timestamp, so they sort after anything already queued.
    pub(crate) fn push_keyboard(&self, data: &[u8]) {
        let device = DeviceName::intern(KEYBOARD_DEVICE);
        self.capture.lock().record(data, &device);
        let mut state = self.parse_state.lock();
        let timestamp_us = state.newest_timestamp();
        parse_midi_message(data, &Player::Local, &device, timestamp_us, &mut state);
    }

    /// Close connections to ports that are gone, letting go of what was held
    /// on them, so that the device opens again when it is plugged back in.
    fn close_unplugged(&self, ports: &[MidiPortInfo]) {
        let available: HashSet<&str> = ports.iter().map(|port| port.id.as_str()).collect();
        let unplugged: Vec<(String, OpenPort)> = {
            let mut connections = self.connections.lock();
            let names = plan_unplugged(
                &available,
                connections
                    .iter()
                    .map(|(name, open)| (name.as_str(), open.id.as_str())),
            );
            names
                .into_iter()
                .filter_map(|name| connections.remove_entry(&name))
                .collect()
        };
        // Connections drop here, with no manager lock held.
        for (name, connection) in unplugged {
            drop(connection);
            println!("[MIDI] Unplugged: {}", name);
            self.release_device(&name);
        }
    }

    /// Match the open ports to what is plugged in: close the ones that are
    /// gone, then open those the patch wants that aren't connected, which are
    /// the devices it names, or every port while it has a deviceless module. A
    /// port that fails to open is tried again on the next call, silently. Call
    /// this periodically.
    pub(crate) fn try_reconnect(&self) {
        let wants_all_devices = OPENS_EVERY_PORT && self.wants_all_devices.load(Ordering::Relaxed);
        if !wants_all_devices && self.desired_devices.lock().is_empty() {
            return;
        }
        let Some(ports) = Self::list_ports() else {
            return;
        };
        self.close_unplugged(&ports);
        let available: Vec<String> = ports.into_iter().map(|p| p.name).collect();
        let to_open = {
            let connected: HashSet<String> = self.connections.lock().keys().cloned().collect();
            let desired = self.desired_devices.lock();
            plan_reconnects(&available, &connected, &desired, wants_all_devices)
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
mod peer_tests;
#[cfg(test)]
mod tests;
