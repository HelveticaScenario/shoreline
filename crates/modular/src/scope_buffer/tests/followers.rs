use super::*;

fn key(module_id: &str) -> ScopeBufferKey {
    ScopeBufferKey {
        module_id: module_id.into(),
        port_name: "output".into(),
        lane: 0,
        side: None,
        ms_per_frame: 500,
        trigger_threshold: Some((0, ScopeMode::Single)),
        timebase_division: None,
        trigger_source: None,
        headless: None,
    }
}

/// A `SINGLE` master lane and its follower, fed a sine and its quadrature in
/// lockstep for `samples` samples.
fn single_pair(samples: usize) -> (ScopeBuffer, ScopeBuffer) {
    let new = || {
        ScopeBuffer::new_with_options(500, Some((0, ScopeMode::Single)), None, OutputType::Cv, SR)
    };
    let (mut master, mut follower) = (new(), new());
    feed_pair(&mut master, &mut follower, 0, samples);
    (master, follower)
}

fn feed_pair(master: &mut ScopeBuffer, follower: &mut ScopeBuffer, from: usize, samples: usize) {
    for n in from..from + samples {
        let phase = std::f32::consts::TAU * 220.0 * n as f32 / SR;
        let step = master.push_as_master(4.0 * phase.sin());
        follower.push_as_follower(4.0 * phase.cos(), step);
    }
}

/// Apply `control` to both lanes, as a group control does, then align the
/// follower to the master.
fn control_and_align(
    master: ScopeBuffer,
    follower: ScopeBuffer,
    control: impl Fn(&mut ScopeBuffer),
) -> (ScopeBuffer, ScopeBuffer) {
    let (mk, fk) = (key("m"), key("f"));
    let mut group = HashMap::from([(mk.clone(), master), (fk.clone(), follower)]);
    for buf in group.values_mut() {
        control(buf);
    }
    align_group_followers(&[mk.clone(), fk.clone()], Some(&mk), &mut group);
    (group.remove(&mk).unwrap(), group.remove(&fk).unwrap())
}

#[test]
fn a_follower_frozen_in_lockstep_keeps_its_shot_through_group_controls() {
    let (master, follower) = single_pair(SCOPE_RING_CAPACITY + SR as usize);
    assert!(master.frozen && follower.frozen);
    let held = follower
        .completed_capture
        .expect("the follower holds a shot");

    let (master, follower) = control_and_align(master, follower, |buf| {
        let _ = buf.set_timebase_override(Some(10.0), None);
    });
    let (_, follower) = control_and_align(master, follower, |buf| {
        let _ = buf.set_trigger_threshold(1.0);
    });

    assert_eq!(follower.completed_capture, Some(held));
    assert_eq!(
        follower.compute_stats().active_mode,
        ScopeActiveMode::Single
    );
}

#[test]
fn a_follower_completes_its_shot_with_the_master_after_a_threshold_change() {
    // Fire, then change the threshold partway into the 500 ms shot.
    let (mut master, mut follower) = single_pair((0.1 * SR) as usize);
    assert!(master.is_recording() && follower.is_recording());

    (master, follower) = control_and_align(master, follower, |buf| {
        let _ = buf.set_trigger_threshold(0.5);
    });
    assert!(
        follower.is_recording(),
        "the follower keeps the shot in flight"
    );

    feed_pair(
        &mut master,
        &mut follower,
        (0.1 * SR) as usize,
        (0.5 * SR) as usize,
    );
    assert_eq!(master.compute_stats().active_mode, ScopeActiveMode::Single);
    assert_eq!(
        follower.compute_stats().active_mode,
        ScopeActiveMode::Single
    );
    assert_eq!(
        follower.completed_capture.map(|c| c.start_seq),
        master.completed_capture.map(|c| c.start_seq)
    );
}

#[test]
fn a_follower_keeps_the_trig_shot_its_master_is_recording() {
    let new =
        || ScopeBuffer::new_with_options(500, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    let (mut master, mut follower) = (new(), new());
    feed_pair(&mut master, &mut follower, 0, (0.1 * SR) as usize);
    let pending = master.pending_trigger.expect("the master is recording");

    let (_, follower) = control_and_align(master, follower, |_| {});
    assert_eq!(follower.pending_trigger, Some(pending));
}
