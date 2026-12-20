use super::super::devices::{SongWants, plan_prunes, plan_reconnects, plan_song_closes};
use super::super::{SongMidiKind, TapBinding};
use super::song_wants;
use std::collections::{HashMap, HashSet};

fn set(items: &[&str]) -> HashSet<String> {
    items.iter().map(|s| s.to_string()).collect()
}

fn names(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

fn sorted(mut items: Vec<String>) -> Vec<String> {
    items.sort();
    items
}

fn binding(device: Option<&str>) -> TapBinding {
    TapBinding {
        kind: SongMidiKind::Note,
        number: 36,
        channel: None,
        device: device.map(str::to_string),
    }
}

fn substrings(items: &[&str]) -> SongWants {
    SongWants {
        every_port: false,
        substrings: names(items),
    }
}

#[test]
fn a_binding_naming_no_device_wants_every_port_where_ports_open_freely() {
    let bindings = [binding(Some("pad")), binding(None)];
    assert!(song_wants(&bindings, true).every_port);
    assert!(!song_wants(&bindings, false).every_port);
    assert_eq!(song_wants(&bindings, false).substrings, names(&["pad"]));
}

#[test]
fn device_substrings_are_wanted_once_each() {
    let wants = song_wants(
        &[
            binding(Some("pad")),
            binding(Some("bus")),
            binding(Some("pad")),
        ],
        true,
    );
    assert_eq!(wants, substrings(&["pad", "bus"]));
    assert!(song_wants(&[], true).is_empty());
}

#[test]
fn ports_are_wanted_by_lowercase_substring() {
    let wants = substrings(&["launchpad"]);
    assert!(wants.wants("Launchpad X LPX MIDI"));
    assert!(!wants.wants("IAC Driver Bus 1"));
    assert!(
        SongWants {
            every_port: true,
            substrings: Vec::new()
        }
        .wants("anything")
    );
    assert!(!SongWants::default().wants("anything"));
}

#[test]
fn reconnect_opens_the_ports_the_song_wants() {
    let to_open = plan_reconnects(
        &names(&["Launchpad X", "IAC Driver Bus 1", "Keystep"]),
        &set(&[]),
        &set(&["Keystep"]),
        false,
        &substrings(&["launchpad"]),
    );
    assert_eq!(to_open, names(&["Launchpad X", "Keystep"]));

    let every = SongWants {
        every_port: true,
        substrings: Vec::new(),
    };
    let to_open = plan_reconnects(
        &names(&["Launchpad X", "Keystep"]),
        &set(&["Keystep"]),
        &set(&[]),
        false,
        &every,
    );
    assert_eq!(to_open, names(&["Launchpad X"]));
}

#[test]
fn prune_keeps_a_port_the_song_wants_until_it_lets_go() {
    let mut deferred = HashMap::from([
        ("Launchpad X".to_string(), 2u64),
        ("Keystep".to_string(), 2),
    ]);
    let song = substrings(&["launchpad"]);
    let to_close = plan_prunes(&mut deferred, &set(&[]), 3, &song);
    assert_eq!(to_close, names(&["Keystep"]));
    assert_eq!(deferred.get("Launchpad X"), Some(&2));

    let to_close = plan_prunes(&mut deferred, &set(&[]), 3, &SongWants::default());
    assert_eq!(to_close, names(&["Launchpad X"]));
    assert!(deferred.is_empty());
}

#[test]
fn song_closes_take_only_ports_nothing_else_holds() {
    let connected = set(&["Launchpad X", "IAC Driver Bus 1", "Keystep", "Arturia"]);
    let desired = set(&["Keystep"]);
    let deferred = HashMap::from([("Arturia".to_string(), 4u64)]);
    let to_close = plan_song_closes(&connected, &desired, &deferred, &substrings(&["bus"]));
    assert_eq!(to_close, names(&["Launchpad X"]));

    let to_close = plan_song_closes(&connected, &desired, &deferred, &SongWants::default());
    assert_eq!(
        sorted(to_close),
        names(&["IAC Driver Bus 1", "Launchpad X"])
    );
}
