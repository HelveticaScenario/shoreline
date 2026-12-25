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
mod movements;
mod parse;
mod peers;

use capture::MidiCapture;
pub(crate) use devices::wanted_devices;
use devices::{plan_deferrals, plan_prunes, plan_reconnects, plan_unplugged};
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

/// Play a message from one of this computer's devices, here and for the other
/// people in a session. One without a timestamp takes the newest pending one,
/// so that it sorts after anything already queued.
fn play_local(
    capture: &Mutex<MidiCapture>,
    parse_state: &Mutex<MidiParseState>,
    data: &[u8],
    device: &DeviceName,
    timestamp_us: Option<u64>,
) {
    capture.lock().record(data, device);
    let mut state = parse_state.lock();
    let timestamp_us = timestamp_us.unwrap_or_else(|| state.newest_timestamp());
    parse_midi_message(data, device, timestamp_us, &mut state);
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
                    play_local(
                        &capture,
                        &parse_state,
                        data,
                        &device_name,
                        Some(timestamp_us),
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
        self.close(&self.connected_ports());
    }

    /// Close the connections to `names`, and let go of what is held on each of
    /// them, including one whose connection has already gone, so that it cannot
    /// leave notes latched in modules, here or on the other computers in a
    /// session.
    fn close(&self, names: &[String]) {
        let closed: Vec<(String, OpenPort)> = {
            let mut connections = self.connections.lock();
            names
                .iter()
                .filter_map(|name| connections.remove_entry(name))
                .collect()
        };
        // Dropping a connection tears down its port and can block, so it
        // happens with no manager lock held. Nothing more can arrive from the
        // port after that, so the releases sort last.
        for (name, _connection) in closed {
            println!("[MIDI] Disconnected from: {}", name);
        }
        for name in names {
            let device = DeviceName::intern(name);
            self.parse_state.lock().release(&device);
            self.capture.lock().record_closed(&device);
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
    pub(crate) fn prune_disconnects(&self, applied_update_id: u64) {
        let to_close = {
            let mut deferred = self.deferred_disconnects.lock();
            let desired = self.desired_devices.lock();
            plan_prunes(&mut deferred, &desired, applied_update_id)
        };
        self.close(&to_close);
    }

    /// Queue raw MIDI bytes played on the computer keyboard.
    pub(crate) fn push_keyboard(&self, data: &[u8]) {
        let device = DeviceName::intern(KEYBOARD_DEVICE);
        play_local(&self.capture, &self.parse_state, data, &device, None);
    }

    /// Close connections to ports that are gone, letting go of what was held
    /// on them, so that the device opens again when it is plugged back in.
    fn close_unplugged(&self, ports: &[MidiPortInfo]) {
        let available: HashSet<&str> = ports.iter().map(|port| port.id.as_str()).collect();
        let unplugged = {
            let connections = self.connections.lock();
            plan_unplugged(
                &available,
                connections
                    .iter()
                    .map(|(name, open)| (name.as_str(), open.id.as_str())),
            )
        };
        self.close(&unplugged);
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
mod capture_tests;
#[cfg(test)]
mod module_tests;
#[cfg(test)]
mod peer_tests;
#[cfg(test)]
mod tests;
