use super::*;

fn assert_same_snapshot(buffer: &ScopeBuffer, mirrors: &ScopeMirrors) {
    let plan = buffer.snapshot_plan();
    let ring = mirrors.ring(plan.ring_id).expect("synced ring");
    let (got_data, got) = plan.render(ring);
    let (want_data, want) = buffer.snapshot();
    assert_eq!(got_data.to_vec(), want_data.to_vec());
    assert_eq!(
        got.envelope_min.map(|e| e.to_vec()),
        want.envelope_min.map(|e| e.to_vec())
    );
    assert_eq!(
        got.envelope_max.map(|e| e.to_vec()),
        want.envelope_max.map(|e| e.to_vec())
    );
    assert_eq!((got.min, got.max), (want.min, want.max));
    assert_eq!(
        (got.valid_start, got.valid_end),
        (want.valid_start, want.valid_end)
    );
    assert_eq!(got.active_mode, want.active_mode);
    assert_eq!(got.detected_hz, want.detected_hz);
}

#[test]
fn snapshots_rendered_from_a_synced_mirror_match_the_ring() {
    // One bar at 48 kHz renders a decimated envelope; syncing between pushes
    // of uneven size, across ring wraps, a ring restart and a history
    // transfer, keeps every rendered snapshot identical to the ring's own.
    let mut mirrors = ScopeMirrors::default();
    let mut scope = ScopeBuffer::new_with_options(
        0,
        Some((0, ScopeMode::Trig)),
        Some("bar"),
        OutputType::Cv,
        SR,
    );
    let mut n = 0usize;
    for chunk in [700usize, 48_000, 3, 120_000, 200_000, 1] {
        for _ in 0..chunk {
            let t = n as f32 / SR;
            scope.push(3.0 * (std::f32::consts::TAU * 110.0 * t).sin());
            n += 1;
        }
        mirrors.sync(&scope);
        assert_same_snapshot(&scope, &mirrors);
    }

    let job = scope.set_trigger_mode("roll");
    scope.settle_scan(job);
    scope.frozen = true;
    let job = scope.set_trigger_mode("trig");
    scope.settle_scan(job);
    push_sine(&mut scope, 220.0, 2.0, 0.5, 0.3);
    mirrors.sync(&scope);
    assert_same_snapshot(&scope, &mirrors);

    let mut next = ScopeBuffer::new_with_options(
        0,
        Some((0, ScopeMode::Trig)),
        Some("bar"),
        OutputType::Cv,
        SR,
    );
    next.transfer_history_from(&mut scope, true);
    push_sine(&mut next, 220.0, 2.0, 0.5, 0.1);
    mirrors.sync(&next);
    mirrors.prune();
    assert_same_snapshot(&next, &mirrors);
}

#[test]
fn mirror_sync_copies_only_samples_written_since_the_last_sync() {
    let mut mirrors = ScopeMirrors::default();
    let mut scope = ScopeBuffer::new_with_options(100, None, None, OutputType::Cv, SR);
    for _ in 0..1000 {
        scope.push(1.0);
    }
    mirrors.sync(&scope);
    // Samples already synced are never read from the ring again.
    scope.ring[10] = 9.0;
    for _ in 0..10 {
        scope.push(2.0);
    }
    mirrors.sync(&scope);
    let ring = mirrors.ring(scope.ring_id).unwrap();
    assert_eq!(ring[10], 1.0);
    assert_eq!(&ring[1000..1010], &[2.0; 10]);
}

#[test]
fn prune_drops_mirrors_of_rings_no_longer_synced() {
    let mut mirrors = ScopeMirrors::default();
    let scope = ScopeBuffer::new_with_options(100, None, None, OutputType::Cv, SR);
    mirrors.sync(&scope);
    mirrors.prune();
    assert!(mirrors.ring(scope.ring_id).is_some());
    mirrors.prune();
    assert!(mirrors.ring(scope.ring_id).is_none());
}
