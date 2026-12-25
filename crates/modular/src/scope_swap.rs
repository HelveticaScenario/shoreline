//! Installing a patch update's scope membership on the audio thread.
//!
//! The main thread holds the scope lock for its copies and control changes,
//! so the audio thread only ever `try_lock`s it. A patch swap that loses that
//! race plays its new patch at once and leaves its scope membership pending,
//! retried every block and every callback until it installs.

use crate::audio::{ScopeBuffer, ScopeGroup, ScopeStash, ScopeState};
use crate::commands::{PatchUpdate, TransferSourceIds};
use modular_core::types::{PreviousIds, ScopeBufferKey, ScopeLane};
use std::collections::HashMap;

/// A patch update whose scope membership waits for the scope lock. Its patch
/// is already playing, so its taps stash into `update.scope_stash_next`.
pub(crate) struct PendingScopeSwap {
    pub update: Box<PatchUpdate>,
    /// False when this update superseded one whose membership never
    /// installed: the live buffers then belong to a patch that
    /// `transfer_sources` does not describe, so every buffer starts fresh.
    pub carry_history: bool,
}

/// Whether `live` taps the same output as `next`, where `prev_mod` is the
/// live module `next`'s module takes its state from (`None` for a fresh one).
pub(crate) fn same_tap_as_prev(
    live: &ScopeBufferKey,
    next: &ScopeBufferKey,
    prev_mod: Option<&str>,
) -> bool {
    prev_mod.is_some_and(|pm| live.module_id == pm)
        && live.port_name == next.port_name
        && live.lane == next.lane
        && live.side == next.side
}

fn same_scope_config(live: &ScopeBufferKey, next: &ScopeBufferKey) -> bool {
    live.ms_per_frame == next.ms_per_frame
        && live.trigger_threshold == next.trigger_threshold
        && live.timebase_division == next.timebase_division
        && live.headless == next.headless
}

fn trigger_source_matches_prev(
    live: &Option<ScopeLane>,
    next: &Option<ScopeLane>,
    previous_ids: &TransferSourceIds<'_>,
) -> bool {
    match (live, next) {
        (None, None) => true,
        (Some(l), Some(n)) => {
            previous_ids
                .previous(&n.module_id)
                .is_some_and(|pm| l.module_id == pm)
                && l.port_name == n.port_name
                && l.lane == n.lane
                && l.side == n.side
        }
        _ => false,
    }
}

/// Whether `live` is the buffer `next` continues: same tap and the same
/// DSL configuration, with every module id read through `previous_ids`.
fn continues_live(
    live: &ScopeBufferKey,
    next: &ScopeBufferKey,
    previous_ids: &TransferSourceIds<'_>,
) -> bool {
    same_tap_as_prev(live, next, previous_ids.previous(&next.module_id))
        && same_scope_config(live, next)
        && trigger_source_matches_prev(&live.trigger_source, &next.trigger_source, previous_ids)
}

/// Install `update`'s scope membership into `live`, which the caller holds
/// locked, and swap `update`'s stash into `stash`. Samples stashed against the
/// outgoing membership land first, then those `update` stashed while it was
/// pending, so `stash` is left empty. Displaced state stays in `update` for a
/// main-thread drop (where its rings are recycled). Never allocates.
pub(crate) fn install_scope_membership(
    update: &mut PatchUpdate,
    carry_history: bool,
    live: &mut ScopeState,
    stash: &mut ScopeStash,
) {
    stash.settle(&mut live.buffers, &live.groups);
    if carry_history {
        carry_buffers(update, &mut live.buffers);
        carry_group_masters(update, &live.groups);
    }
    // Reset follower flags across every buffer first so a scope shrunk to one
    // lane never keeps a stale follower role.
    for buf in update.scope_next.buffers.values_mut() {
        buf.set_trigger_follower(false);
    }
    for group in &update.scope_next.groups {
        if let Some(mi) = group.master_idx {
            for (i, key) in group.keys.iter().enumerate() {
                if i != mi
                    && let Some(buf) = update.scope_next.buffers.get_mut(key)
                {
                    buf.set_trigger_follower(true);
                }
            }
        }
    }
    std::mem::swap(live, &mut update.scope_next);
    std::mem::swap(stash, &mut update.scope_stash_next);
    stash.settle(&mut live.buffers, &live.groups);
}

/// Move each continuing live buffer into `update.scope_next.buffers` in place,
/// then carry ring history across config-only edits (such as a changed
/// timebase on a live or held `SINGLE` scope) to buffers on the same tap.
fn carry_buffers(update: &mut PatchUpdate, scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>) {
    let previous_ids = TransferSourceIds(&update.transfer_sources);
    for (key, buffer) in update.scope_next.buffers.iter_mut() {
        let keeps_ids = previous_ids.previous(&key.module_id) == Some(key.module_id.as_str())
            && key.trigger_source.as_ref().is_none_or(|ts| {
                previous_ids.previous(&ts.module_id) == Some(ts.module_id.as_str())
            });
        let live = if keeps_ids {
            scopes.get_mut(key)
        } else {
            scopes
                .iter_mut()
                .find(|(k, b)| !b.carried && continues_live(k, key, &previous_ids))
                .map(|(_, b)| b)
        };
        if let Some(live) = live
            && !live.carried
        {
            std::mem::swap(buffer, live);
            buffer.carried = true;
            live.carried = true;
        }
    }
    for (key, buffer) in update.scope_next.buffers.iter_mut() {
        if std::mem::take(&mut buffer.carried) {
            continue;
        }
        let prev_mod = previous_ids.previous(&key.module_id);
        if let Some((prev_key, prev_buf)) = scopes.iter_mut().find(|(k, b)| {
            b.total_written > 0 && k.headless == key.headless && same_tap_as_prev(k, key, prev_mod)
        }) {
            let same_dsl_threshold = prev_key.trigger_threshold == key.trigger_threshold;
            buffer.transfer_history_from(prev_buf, same_dsl_threshold);
        }
    }
}

/// Keep a live UI-selected trigger master when its group's DSL config is
/// unchanged and names no explicit `triggerSource`.
fn carry_group_masters(update: &mut PatchUpdate, groups: &[ScopeGroup]) {
    let previous_ids = TransferSourceIds(&update.transfer_sources);
    for next_group in update.scope_next.groups.iter_mut() {
        if next_group.master_idx.is_none()
            && let Some(nk0) = next_group.keys.first()
            && let Some(live_group) = groups.iter().find(|g| {
                g.keys.len() == next_group.keys.len()
                    && g.keys.first().is_some_and(|lk0| {
                        lk0.trigger_source.is_none() && same_scope_config(lk0, nk0)
                    })
                    && next_group.keys.iter().all(|nk| {
                        let prev_mod = previous_ids.previous(&nk.module_id);
                        g.keys.iter().any(|lk| same_tap_as_prev(lk, nk, prev_mod))
                    })
            })
            && let Some(live_master) = live_group.master_key()
        {
            next_group.master_idx = next_group.keys.iter().position(|nk| {
                let prev_mod = previous_ids.previous(&nk.module_id);
                same_tap_as_prev(live_master, nk, prev_mod)
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_core::types::{ModuleIdRemap, OutputType, ScopeActiveMode, ScopeMode};

    const SR: f32 = 48_000.0;

    fn key(module_id: &str, trigger: Option<(i32, ScopeMode)>) -> ScopeBufferKey {
        ScopeBufferKey {
            module_id: module_id.into(),
            port_name: "output".into(),
            lane: 0,
            side: None,
            ms_per_frame: 20,
            trigger_threshold: trigger,
            timebase_division: None,
            trigger_source: None,
            headless: None,
        }
    }

    fn buffer(trigger: Option<(i32, ScopeMode)>) -> ScopeBuffer {
        ScopeBuffer::new_with_options(20, trigger, None, OutputType::Cv, SR)
    }

    fn install(update: &mut PatchUpdate, live: &mut ScopeState) {
        install_scope_membership(update, true, live, &mut ScopeStash::default());
    }

    #[test]
    fn shifted_ids_carry_each_scope_from_the_module_it_continues() {
        // Inserting a module above two scoped ones shifts their ids: `sine-2`
        // now names the module that was `sine-1`, so it continues that
        // module's scope and never the live `sine-2` buffer.
        let mut live = ScopeState::default();
        for (id, level) in [("sine-1", 1.0), ("sine-2", 2.0)] {
            let mut buf = buffer(None);
            for _ in 0..100 {
                buf.push(level);
            }
            live.buffers.insert(key(id, None), buf);
        }
        let mut update = PatchUpdate::default();
        update.set_remaps(&[
            ModuleIdRemap {
                from: "sine-1".into(),
                to: "sine-2".into(),
            },
            ModuleIdRemap {
                from: "sine-2".into(),
                to: "sine-3".into(),
            },
        ]);
        for id in ["sine-2", "sine-3"] {
            update
                .scope_next
                .buffers
                .insert(key(id, None), buffer(None));
        }
        install(&mut update, &mut live);

        for (id, level) in [("sine-2", 1.0), ("sine-3", 2.0)] {
            let (data, stats) = live.buffers[&key(id, None)].snapshot();
            assert_eq!(stats.written_samples, 100.0, "{id}");
            assert_eq!(data[data.len() - 1], level, "{id}");
        }
    }

    #[test]
    fn a_config_edit_transfers_history_and_preserves_ring_capacity() {
        let mut live_buf = buffer(None);
        for _ in 0..100 {
            live_buf.push(1.0);
        }
        let mut live = ScopeState {
            buffers: HashMap::from([(key("osc", None), live_buf)]),
            groups: Vec::new(),
        };
        let mut next = key("osc", None);
        next.ms_per_frame = 40;
        let mut update = PatchUpdate::default();
        update.scope_next.buffers.insert(next.clone(), buffer(None));
        install(&mut update, &mut live);
        assert_eq!(
            live.buffers[&next].ring.len(),
            crate::scope_buffer::SCOPE_RING_CAPACITY
        );
        assert_eq!(live.buffers[&next].total_written, 100);
    }

    #[test]
    fn a_fresh_module_at_a_live_id_starts_an_empty_scope() {
        let mut live = ScopeState::default();
        let mut buf = buffer(None);
        buf.push(1.0);
        live.buffers.insert(key("sine-1", None), buf);
        let mut update = PatchUpdate::default();
        update.transfer_sources.insert("sine-1".into(), None);
        update
            .scope_next
            .buffers
            .insert(key("sine-1", None), buffer(None));
        install(&mut update, &mut live);
        assert_eq!(live.buffers[&key("sine-1", None)].total_written, 0);
    }

    #[test]
    fn an_install_lands_the_samples_stashed_while_it_was_pending() {
        let mut live = ScopeState::default();
        let mut update = PatchUpdate::default();
        update
            .scope_next
            .buffers
            .insert(key("osc", None), buffer(None));
        update.scope_stash_next = ScopeStash::new(vec![key("osc", None)], 64);
        let fill = |_: &ScopeBufferKey, dst: &mut [f32]| {
            dst.fill(1.0);
            true
        };
        update.scope_stash_next.stash(64, fill);

        let mut stash = ScopeStash::default();
        install_scope_membership(&mut update, true, &mut live, &mut stash);
        assert_eq!(live.buffers[&key("osc", None)].total_written, 64);

        // The stash is empty, so the next missed block stashes cleanly.
        stash.stash(64, fill);
        stash.settle(&mut live.buffers, &live.groups);
        let buf = &live.buffers[&key("osc", None)];
        assert_eq!(buf.total_written, 128);
        assert_eq!(buf.continuous_start, 0);
    }

    #[test]
    fn shifted_ids_carry_a_scope_s_controls_across_a_cleared_ring() {
        // A frozen `SINGLE` shot switched to `ROLL` restarts its ring empty.
        let single = Some((0, ScopeMode::Single));
        let mut buf = buffer(single);
        for n in 0..crate::scope_buffer::SCOPE_RING_CAPACITY + 4_800 {
            let t = n as f32 / SR;
            buf.push(4.0 * (std::f32::consts::TAU * 220.0 * t).sin());
        }
        assert!(buf.frozen);
        let _ = buf.set_trigger_mode("roll");
        let _ = buf.set_timebase_override(Some(40.0), None);
        assert_eq!(buf.total_written, 0);
        let mut live = ScopeState::default();
        live.buffers.insert(key("sine-1", single), buf);

        let mut update = PatchUpdate::default();
        update.set_remaps(&[ModuleIdRemap {
            from: "sine-1".into(),
            to: "sine-2".into(),
        }]);
        update
            .scope_next
            .buffers
            .insert(key("sine-2", single), buffer(single));
        install(&mut update, &mut live);

        let stats = live.buffers[&key("sine-2", single)].compute_stats();
        assert_eq!(stats.active_mode, ScopeActiveMode::Roll);
        assert!((stats.ms_per_frame - 40.0).abs() < 0.1);
    }

    /// A live `SINGLE` scope holding a shot taken at 0 V, its trigger line
    /// then dragged to 1 V.
    fn held_single_dragged_to_one_volt() -> ScopeState {
        let mut buf = buffer(Some((0, ScopeMode::Single)));
        for n in 0..4_800 {
            let t = n as f32 / SR;
            buf.push(4.0 * (std::f32::consts::TAU * 220.0 * t).sin());
        }
        assert_eq!(buf.compute_stats().active_mode, ScopeActiveMode::Single);
        let job = buf.set_trigger_threshold(1.0);
        buf.settle_scan(job);
        ScopeState {
            buffers: HashMap::from([(key("osc", Some((0, ScopeMode::Single))), buf)]),
            groups: Vec::new(),
        }
    }

    #[test]
    fn a_held_single_survives_its_live_threshold_written_back_to_source() {
        let mut live = held_single_dragged_to_one_volt();
        let held = live.buffers.values().next().unwrap().completed_capture;
        let next = key("osc", Some((1000, ScopeMode::Single)));
        let mut update = PatchUpdate::default();
        update
            .scope_next
            .buffers
            .insert(next.clone(), buffer(Some((1000, ScopeMode::Single))));
        install(&mut update, &mut live);

        let stats = live.buffers[&next].compute_stats();
        assert_eq!(stats.active_mode, ScopeActiveMode::Single);
        assert_eq!(live.buffers[&next].completed_capture, held);
        assert_eq!(stats.trigger_level, Some(1.0));
    }

    #[test]
    fn a_new_source_threshold_away_from_the_live_one_rearms_single() {
        let mut live = held_single_dragged_to_one_volt();
        let next = key("osc", Some((2000, ScopeMode::Single)));
        let mut update = PatchUpdate::default();
        update
            .scope_next
            .buffers
            .insert(next.clone(), buffer(Some((2000, ScopeMode::Single))));
        install(&mut update, &mut live);

        let stats = live.buffers[&next].compute_stats();
        assert_eq!(stats.active_mode, ScopeActiveMode::Arm);
        assert_eq!(stats.trigger_level, Some(2.0));
    }
}
