use super::*;

#[test]
fn trigger_mode_never_auto_switches_and_toggles_cleanly() {
    let mut scope =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    push_sine(&mut scope, 261.63, 5.0, 0.0, 0.4);
    assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Trig);

    // 2 s of DC +1.25 V: stays in TRIG mode (no automatic fallback to ROLL).
    for _ in 0..(2.0 * SR) as usize {
        scope.push(1.25);
    }
    assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Trig);

    // Explicitly toggling trigger off enters ROLL mode and tracks DC live.
    let job = scope.set_trigger_mode("roll");
    scope.settle_scan(job);
    for _ in 0..(0.1 * SR) as usize {
        scope.push(1.25);
    }
    let roll_stats = scope.compute_stats();
    assert_eq!(roll_stats.active_mode, ScopeActiveMode::Roll);
    assert!((roll_stats.min - 1.25).abs() < 0.01);
    assert!((roll_stats.max - 1.25).abs() < 0.01);

    // Explicitly toggling trigger back on re-locks on a periodic signal.
    let job = scope.set_trigger_mode("trig");
    scope.settle_scan(job);
    push_sine(&mut scope, 261.63, 5.0, 0.0, 0.4);
    assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Trig);
}

#[test]
fn trig_output_defaults_to_tempo_bar_window_and_preserves_single_sample_spikes() {
    let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Trig, SR);
    scope.set_transport(120.0, 4);

    for n in 0..(0.1 * SR) as usize {
        scope.push(if n == 37 { 5.0 } else { 0.0 });
    }
    let stats = scope.compute_stats();
    assert_eq!(stats.active_mode, ScopeActiveMode::Roll);
    assert_eq!(stats.timebase_label.as_deref(), Some("1 bar"));
    assert!((stats.ms_per_frame - 2000.0).abs() < 1.0);
    assert!(stats.envelope_max.is_some() && stats.envelope_min.is_some());
    assert!((stats.max - 5.0).abs() < 1e-4);

    // Changing BPM to 60 updates the 1-bar window to 4000 ms immediately without losing the spike!
    scope.set_transport(60.0, 4);
    let stats_60 = scope.compute_stats();
    assert_eq!(stats_60.timebase_label.as_deref(), Some("1 bar"));
    assert!((stats_60.ms_per_frame - 4000.0).abs() < 1.0);
    assert!((stats_60.max - 5.0).abs() < 1e-4);
}

#[test]
fn master_follower_trigger_preserves_quadrature_phase_and_synced_roll_fallback() {
    let mut master =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    let mut follower =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);

    let n = (SR * 0.4) as usize;
    for i in 0..n {
        let t = i as f32 / SR;
        let phase = std::f32::consts::TAU * 261.63 * t;
        let step = master.push_as_master(phase.sin() * 5.0);
        follower.push_as_follower(phase.cos() * 5.0, step);
    }

    let m_stats = master.compute_stats();
    let f_stats = follower.compute_stats();
    assert_eq!(m_stats.active_mode, ScopeActiveMode::Trig);
    assert_eq!(f_stats.active_mode, ScopeActiveMode::Trig);
    let m_trig = m_stats
        .trigger_level
        .expect("master should report trigger level") as f32;
    assert!(f_stats.trigger_level.is_none());

    let m0 = master.get_buffer()[0];
    let f0 = follower.get_buffer()[0];
    assert!(
        m0 >= m_trig - 0.01 && m0 < m_trig + 0.25,
        "master sample 0 should sit right on the rising trigger threshold ({m_trig} V), got {m0}"
    );
    assert!(
        f0 > 4.95,
        "quadrature follower sample 0 should be right at +5 V peak, got {f0}"
    );

    // When master has no crossing, follower stays a follower in `WAIT` (never
    // falls back to locking on its own signal).
    let mk = ScopeBufferKey {
        module_id: "m".into(),
        port_name: "output".into(),
        lane: 0,
        side: None,
        ms_per_frame: 10,
        trigger_threshold: Some((0, ScopeMode::Trig)),
        timebase_division: None,
        trigger_source: None,
        headless: None,
    };
    let mut fk = mk.clone();
    fk.module_id = "f".into();
    let job = master.set_trigger_threshold(10.0);
    master.settle_scan(job);
    let mut group = HashMap::from([(mk.clone(), master), (fk.clone(), follower)]);
    align_group_followers(&[mk.clone(), fk.clone()], Some(&mk), &mut group);
    let wait_follower = group[&fk].compute_stats();
    assert_eq!(wait_follower.active_mode, ScopeActiveMode::Wait);
    assert!(wait_follower.trigger_level.is_none());

    // Explicitly toggling both to ROLL switches master & follower cleanly.
    let mut master = group.remove(&mk).unwrap();
    let mut follower = group.remove(&fk).unwrap();
    let job = master.set_trigger_mode("roll");
    master.settle_scan(job);
    let job = follower.set_trigger_mode("roll");
    follower.settle_scan(job);
    for _ in 0..512 {
        let step = master.push_as_master(0.0);
        follower.push_as_follower(0.0, step);
    }
    assert_eq!(master.compute_stats().active_mode, ScopeActiveMode::Roll);
    assert_eq!(follower.compute_stats().active_mode, ScopeActiveMode::Roll);
}

#[test]
fn untriggered_wait_and_stalled_trig_report_live_envelope_stats() {
    // Trigger threshold at 0 V while signal swings strictly between +2 V and +8 V:
    // never crosses 0 V (stays in WAIT), yet stats report the live [2, 8] V range and pitch.
    let mut scope =
        ScopeBuffer::new_with_options(20, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    push_sine(&mut scope, 261.63, 3.0, 5.0, 0.3);
    let wait_stats = scope.compute_stats();
    assert_eq!(wait_stats.active_mode, ScopeActiveMode::Wait);
    assert!(
        (wait_stats.min - 2.0).abs() < 0.25,
        "expected live min ~2 V while waiting, got {}",
        wait_stats.min
    );
    assert!(
        (wait_stats.max - 8.0).abs() < 0.25,
        "expected live max ~8 V while waiting, got {}",
        wait_stats.max
    );
    let hz = wait_stats
        .detected_hz
        .expect("live pitch should still detect while waiting for trigger");
    assert!((hz - 261.63).abs() < 2.0, "expected ~261.63 Hz, got {hz}");

    // Move trigger into signal -> locks into TRIG; drag outside signal while paused -> enters WAIT!
    let job = scope.set_trigger_threshold(5.0);
    scope.settle_scan(job);
    push_sine(&mut scope, 261.63, 3.0, 5.0, 0.2);
    assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Trig);

    let job = scope.set_trigger_threshold(10.0);
    scope.settle_scan(job);
    assert_eq!(
        scope.compute_stats().active_mode,
        ScopeActiveMode::Wait,
        "dragging threshold outside signal span must clear stale capture"
    );

    let job = scope.set_trigger_threshold(5.0);
    scope.settle_scan(job);
    assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Trig);

    push_sine(&mut scope, 261.63, 1.0, 12.0, 0.5);
    let stale_stats = scope.compute_stats();
    assert!(
        stale_stats.max > 12.5,
        "stalled TRIG capture should report new live max ~13 V, got {}",
        stale_stats.max
    );
}

#[test]
fn single_mode_captures_freezes_zooms_and_rearms() {
    let mut scope =
        ScopeBuffer::new_with_options(500, Some((0, ScopeMode::Single)), None, OutputType::Cv, SR);
    // Starts armed before any crossing occurs.
    for _ in 0..256 {
        scope.push(-1.0);
    }
    assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Arm);

    // Feed a 261.63 Hz sine -> captures one 500 ms shot and enters `Single` (HELD).
    push_sine(&mut scope, 261.63, 4.0, 0.0, 0.6);
    let held = scope.compute_stats();
    assert_eq!(held.active_mode, ScopeActiveMode::Single);
    assert!((held.max - 4.0).abs() < 0.1);
    assert!(held.envelope_max.is_some());
    let frozen_buf: Vec<f32> = scope.get_buffer().to_vec();

    // Feed a totally different amplitude (9 V) and silence for > 6 s (past full ring):
    // frozen shot must not budge or get overwritten!
    push_sine(&mut scope, 440.0, 9.0, 0.0, 0.3);
    for _ in 0..(6.0 * SR) as usize {
        scope.push(0.0);
    }
    assert!(scope.frozen);
    let still_held = scope.compute_stats();
    assert_eq!(still_held.active_mode, ScopeActiveMode::Single);
    assert_eq!(scope.get_buffer().to_vec(), frozen_buf);
    assert!((still_held.max - 4.0).abs() < 0.1);

    // Zoom INTO the frozen 500 ms shot down to 10 ms -> switches straight to
    // full-rate un-decimated samples with exact 261.63 Hz pitch!
    let job = scope.set_timebase_override(Some(10.0), None);
    scope.settle_scan(job);
    let zoomed = scope.compute_stats();
    assert_eq!(zoomed.active_mode, ScopeActiveMode::Single);
    assert!((zoomed.ms_per_frame - 10.0).abs() < 0.1);
    assert!(zoomed.envelope_max.is_none());
    assert_eq!(zoomed.display_samples, 480);
    assert!((zoomed.max - 4.0).abs() < 0.1);
    let hz = zoomed
        .detected_hz
        .expect("full-rate pitch on zoomed SINGLE");
    assert!((hz - 261.63).abs() < 1.5, "expected ~261.63 Hz, got {hz}");

    // Leaving frozen SINGLE into ROLL starts fresh (does not splice old frozen data).
    let job = scope.set_trigger_mode("roll");
    scope.settle_scan(job);
    assert_eq!(scope.total_written, 0);
    let empty_roll = scope.compute_stats();
    assert_eq!(empty_roll.valid_start, 0);
    assert_eq!(empty_roll.valid_end, 0);

    // Re-arm -> waits until next crossing, then captures the new 9 V wave.
    let job = scope.set_trigger_mode("arm");
    scope.settle_scan(job);
    assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Arm);
    push_sine(&mut scope, 440.0, 9.0, 0.0, 0.2);
    let recaptured = scope.compute_stats();
    assert_eq!(recaptured.active_mode, ScopeActiveMode::Single);
    assert!((recaptured.max - 9.0).abs() < 0.2);
}

#[test]
fn paused_ring_supports_auto_timebase_zoom_trigger_toggle_and_threshold_scrub() {
    let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
    push_sine(&mut scope, 261.63, 5.0, 0.0, 0.6);

    // Engine is now paused: push ZERO additional samples below.
    // 1. Toggle ROLL -> TRIG: immediately locks on a rising 0 V crossing in the ring.
    let job = scope.set_trigger_mode("trig");
    scope.settle_scan(job);
    let (trig_buf, trig_stats) = scope.snapshot();
    assert_eq!(trig_stats.active_mode, ScopeActiveMode::Trig);
    assert!(trig_buf[0] >= 0.0 && trig_buf[0] < 0.5);

    // 2. Zoom timebase 500 ms -> 10 ms while paused.
    let job = scope.set_timebase_override(Some(10.0), None);
    scope.settle_scan(job);
    let (zoom_buf, zoom_stats) = scope.snapshot();
    assert_eq!(zoom_stats.active_mode, ScopeActiveMode::Trig);
    assert!((zoom_stats.ms_per_frame - 10.0).abs() < 0.1);
    assert_eq!(zoom_buf.len(), 480);
    assert!(zoom_buf[0] >= 0.0 && zoom_buf[0] < 0.3);

    // 3. Scrub trigger threshold to +2.5 V while paused: sample 0 moves to +2.5 V!
    let job = scope.set_trigger_threshold(2.5);
    scope.settle_scan(job);
    let (scrub_buf, scrub_stats) = scope.snapshot();
    assert_eq!(scrub_stats.active_mode, ScopeActiveMode::Trig);
    assert!(
        scrub_buf[0] >= 2.5 && scrub_buf[0] < 2.8,
        "expected sample 0 right above +2.5 V, got {}",
        scrub_buf[0]
    );

    // 4. Zoom back OUT to 200 ms while paused: finds an earlier crossing spanning 200 ms.
    let job = scope.set_timebase_override(Some(200.0), None);
    scope.settle_scan(job);
    let (_, wide_stats) = scope.snapshot();
    assert_eq!(wide_stats.active_mode, ScopeActiveMode::Trig);
    assert!((wide_stats.ms_per_frame - 200.0).abs() < 0.5);
    assert!(wide_stats.envelope_max.is_some());
}

#[test]
fn nan_and_inf_samples_do_not_poison_envelope_or_triggering() {
    let mut scope =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    scope.push(f32::NAN);
    scope.push(f32::INFINITY);
    scope.push(f32::NEG_INFINITY);
    push_sine(&mut scope, 261.63, 4.0, 0.0, 0.2);
    let stats = scope.compute_stats();
    assert_eq!(stats.active_mode, ScopeActiveMode::Trig);
    assert!(stats.min.is_finite() && stats.max.is_finite());
    assert!((stats.max - 4.0).abs() < 0.2);
    let hz = stats
        .detected_hz
        .expect("pitch should still lock after NaN/Inf");
    assert!((hz - 261.63).abs() < 2.0);
}
