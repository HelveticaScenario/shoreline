//! Notes a grid plays on a `$cycle` while their keys are down. A live note
//! sounds on a lane over whatever the pattern plays there, until its key comes
//! up and the lane goes back to the pattern.

use modular_dsp_common::utils::{TempGate, TempGateState};
use modular_runtime::poly::PORT_MAX_LANES;

/// A live note sounding on a lane.
#[derive(Clone, Copy, Debug)]
pub(super) struct LiveVoice {
    /// The MIDI note, or on a kit the lane, its key plays.
    pub(super) key: u8,
    pub(super) cv: f32,
    pub(super) velocity: f32,
    /// When it started, counted in live notes, so the oldest is stolen first.
    pub(super) age: u64,
    pub(super) gate: TempGate,
    pub(super) trigger: TempGate,
}

impl LiveVoice {
    /// A note starting now: its gate opens after `hold` samples low, so a lane
    /// it takes over starts a new note, and its trigger fires for `hold`.
    pub(super) fn start(key: u8, cv: f32, velocity: f32, age: u64, hold: u32) -> Self {
        let mut gate = TempGate::new_gate(TempGateState::Low);
        gate.set_state(TempGateState::Low, TempGateState::High, hold);
        let mut trigger = TempGate::new_gate(TempGateState::Low);
        trigger.set_state(TempGateState::High, TempGateState::Low, hold);
        Self {
            key,
            cv,
            velocity,
            age,
            gate,
            trigger,
        }
    }
}

/// What a lane is doing, as a new live note chooses one.
#[derive(Clone, Copy)]
pub(super) struct LaneUse {
    /// The live note on it, by key and age.
    pub(super) live: Option<(u8, u64)>,
    /// Whether the pattern is playing a note on it.
    pub(super) playing: bool,
}

/// The lane a live note on `key` takes among `lanes`: the lane already
/// playing it, else one playing nothing, else one the pattern plays, whose
/// note it covers, else the one holding the oldest live note.
pub(super) fn live_lane(lanes: &[LaneUse], key: u8) -> Option<usize> {
    let lanes = &lanes[..lanes.len().min(PORT_MAX_LANES)];
    let find = |pick: &dyn Fn(&LaneUse) -> bool| lanes.iter().position(pick);
    find(&|lane| lane.live.is_some_and(|(k, _)| k == key))
        .or_else(|| find(&|lane| lane.live.is_none() && !lane.playing))
        .or_else(|| find(&|lane| lane.live.is_none()))
        .or_else(|| {
            lanes
                .iter()
                .enumerate()
                .filter_map(|(i, lane)| lane.live.map(|(_, age)| (age, i)))
                .min()
                .map(|(_, i)| i)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FREE: LaneUse = LaneUse {
        live: None,
        playing: false,
    };
    const PLAYING: LaneUse = LaneUse {
        live: None,
        playing: true,
    };
    const fn live(key: u8, age: u64) -> LaneUse {
        LaneUse {
            live: Some((key, age)),
            playing: false,
        }
    }

    #[test]
    fn a_live_note_takes_a_free_lane_then_steals() {
        assert_eq!(live_lane(&[PLAYING, FREE], 60), Some(1));
        assert_eq!(live_lane(&[live(62, 1), PLAYING], 60), Some(1));
        assert_eq!(live_lane(&[live(62, 3), live(64, 2)], 60), Some(1));
        assert_eq!(live_lane(&[live(62, 3), live(60, 5)], 60), Some(1));
        assert_eq!(live_lane(&[], 60), None);
    }
}
