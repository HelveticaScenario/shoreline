//! Pure device-lifecycle planning for the manager's patch-update sync and
//! deferred-close pruning. Kept free of MIDI I/O so it is unit-testable
//! without real ports.

use std::collections::{HashMap, HashSet};

/// The devices a patch's MIDI modules name, given each one's module type and
/// `device` param, and whether any listens to every device by naming none.
/// The computer keyboard has no port, so naming it wants nothing opened.
pub(crate) fn wanted_devices<'a>(
    modules: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
) -> (HashSet<String>, bool) {
    let mut devices = HashSet::new();
    let mut wants_all_devices = false;
    for (module_type, device) in modules {
        if !matches!(module_type, "$midiCV" | "$midiCC") {
            continue;
        }
        match device {
            Some(super::KEYBOARD_DEVICE) => {}
            Some(device) if !device.is_empty() => {
                devices.insert(device.to_string());
            }
            _ => wants_all_devices = true,
        }
    }
    (devices, wants_all_devices)
}

/// Pure bookkeeping for `sync_devices`: record deferred closes for dropped
/// devices, cancel deferrals for re-referenced ones, and set `desired`.
pub(super) fn plan_deferrals(
    connected: &HashSet<String>,
    device_names: &HashSet<String>,
    wants_all_devices: bool,
    update_id: u64,
    deferred: &mut HashMap<String, u64>,
    desired: &mut HashSet<String>,
) {
    if wants_all_devices {
        // A deviceless MIDI module receives from every open device, so every
        // connected (and previously desired) device stays wanted: cancel all
        // pending closes and keep `desired` a superset of what it was.
        deferred.clear();
        desired.extend(device_names.iter().cloned());
        desired.extend(connected.iter().cloned());
        return;
    }

    // Open devices that are no longer wanted → schedule a deferred close, keeping
    // the earliest id (soonest provably-safe close; a still-pending entry implies
    // no re-reference has happened since, so every later update also drops it).
    for name in connected {
        if !device_names.contains(name) {
            deferred.entry(name.clone()).or_insert(update_id);
        }
    }
    // Wanted devices → cancel any pending close.
    for name in device_names {
        deferred.remove(name);
    }
    *desired = device_names.clone();
}

/// The available ports `try_reconnect` opens: those not connected that the
/// patch wants, which is every one while a deviceless module listens to all.
pub(super) fn plan_reconnects(
    available: &[String],
    connected: &HashSet<String>,
    desired: &HashSet<String>,
    wants_all_devices: bool,
) -> Vec<String> {
    available
        .iter()
        .filter(|name| !connected.contains(*name) && (wants_all_devices || desired.contains(*name)))
        .cloned()
        .collect()
}

/// The names of the open ports that are no longer plugged in, given the id of
/// each port. Two controllers can share a name, but not an id.
pub(super) fn plan_unplugged<'a>(
    available: &HashSet<&str>,
    connected: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Vec<String> {
    connected
        .into_iter()
        .filter(|(_, id)| !available.contains(id))
        .map(|(name, _)| name.to_string())
        .collect()
}

/// Pure bookkeeping for `prune_disconnects`: drain and return deferred devices
/// whose dropping update has applied (`uid <= applied`) and that the current
/// patch does not want. The `desired` guard covers the explicit `connect()`
/// path, which re-adds a device without going through `plan_deferrals`.
pub(super) fn plan_prunes(
    deferred: &mut HashMap<String, u64>,
    desired: &HashSet<String>,
    applied: u64,
) -> Vec<String> {
    let to_close: Vec<String> = deferred
        .iter()
        .filter(|(name, uid)| **uid <= applied && !desired.contains(*name))
        .map(|(name, _)| name.clone())
        .collect();
    for name in &to_close {
        deferred.remove(name);
    }
    to_close
}
