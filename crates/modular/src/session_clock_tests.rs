use super::*;

fn cfg_120_4_4(origin_ms: f64, origin_bar: f64) -> SessionClockConfig {
    SessionClockConfig {
        origin_ms,
        origin_bar,
        tempo: 120.0,
        numerator: 4,
        denominator: 4,
        next_origin_bar: None,
        next_tempo: None,
        next_numerator: None,
        next_denominator: None,
        next_reset_bar: None,
        restart_epoch: None,
    }
}

#[test]
fn bar_advances_linearly_with_time_and_samples() {
    let mut clock = SessionClockState::new();
    clock.install(Some(cfg_120_4_4(10_000.0, 4.0)));
    // At 120 BPM 4/4, 1 bar = 2000 ms. 1500 ms later = bar 4.75.
    clock.capture_buffer_state_at(11_500.0, 48_000.0, 256, true);
    let bar0 = clock.bar_at_frame(0).unwrap();
    assert!((bar0 - 4.75).abs() < 1e-9);
    // 48_000 samples = 1 second = 0.5 bars -> bar 5.25 (bar_index 5, phase 0.25).
    let ext = clock.external_clock_at_frame(48_000).unwrap();
    assert!((ext.bar_phase - 0.25).abs() < 1e-9);
    assert!((ext.bpm - 120.0).abs() < 1e-9);
    assert_eq!(ext.bar_index, Some(5));
    assert_eq!(ext.time_signature, Some((4, 4)));
}

#[test]
fn non_4_4_time_signature_scales_bar_length() {
    let mut clock = SessionClockState::new();
    // 120 BPM 3/4: 3 quarter notes/bar = 1500 ms/bar.
    clock.install(Some(SessionClockConfig {
        origin_ms: 0.0,
        origin_bar: 0.0,
        tempo: 120.0,
        numerator: 3,
        denominator: 4,
        next_origin_bar: None,
        next_tempo: None,
        next_numerator: None,
        next_denominator: None,
        next_reset_bar: None,
        restart_epoch: None,
    }));
    clock.capture_buffer_state_at(1_500.0, 48_000.0, 256, true);
    assert!((clock.bar_at_frame(0).unwrap() - 1.0).abs() < 1e-9);
    assert_eq!(
        clock.external_clock_at_frame(0).unwrap().time_signature,
        Some((3, 4))
    );
}

#[test]
fn pending_start_waits_until_buffer_start_reaches_target_bar() {
    let mut clock = SessionClockState::new();
    clock.install(Some(cfg_120_4_4(0.0, 0.0)));
    clock.request_start_at_bar(2.0);
    // Buffer starts at 1.999 bars (before 2.0) — must NOT release early and wrap bar 0.
    clock.capture_buffer_state_at(3_998.0, 48_000.0, 256, false);
    assert!(!clock.check_pending_start_release());
    // Next buffer starts at >= 2.0 bars — releases cleanly at phase >= 0.0.
    clock.capture_buffer_state_at(4_003.333, 48_000.0, 256, false);
    assert!(clock.check_pending_start_release());
    assert!(clock.external_clock_at_frame(0).unwrap().bar_phase < 0.05);
    // Cleared after release.
    assert!(!clock.check_pending_start_release());
}

#[test]
fn stop_to_play_reanchor_does_not_fire_early_from_stale_pll_history() {
    let mut clock = SessionClockState::new();
    // Playing briefly near bar 0.05 before stopping.
    clock.install(Some(cfg_120_4_4(1_000.0, 0.0)));
    clock.capture_buffer_state_at(1_100.0, 48_000.0, 256, true);
    assert!(clock.bar_at_frame(0).unwrap() >= 0.049);

    // Stopped, then re-anchored to start at bar 0.0 at t = 1_320 ms (+220 ms lead).
    clock.install(Some(cfg_120_4_4(1_320.0, 0.0)));
    clock.request_start_at_bar(0.0);
    clock.capture_buffer_state_at(1_100.0, 48_000.0, 256, false);
    assert!(!clock.check_pending_start_release());
    assert!(clock.bar_at_frame(0).unwrap() < 0.0);

    clock.capture_buffer_state_at(1_325.0, 48_000.0, 256, false);
    assert!(clock.check_pending_start_release());
}

#[test]
fn callback_jitter_never_steps_bar_backwards() {
    let mut clock = SessionClockState::new();
    clock.install(Some(cfg_120_4_4(0.0, 0.0)));
    // Callback 1: at 2000 ms (bar 1.0), 256 frames (~5.333 ms).
    clock.capture_buffer_state_at(2_000.0, 48_000.0, 256, true);
    let end_1 = clock.bar_at_frame(256).unwrap();
    // Callback 2 wakes 2 ms early (wall time 2003 ms < 2005.333 ms).
    clock.capture_buffer_state_at(2_003.0, 48_000.0, 256, true);
    let start_2 = clock.bar_at_frame(0).unwrap();
    assert!(
        start_2 >= end_1 - 1e-12,
        "bar stepped backwards: {start_2} < {end_1}"
    );
}

#[test]
fn tiny_negative_bar_wraps_phase_strictly_below_one() {
    let mut clock = SessionClockState::new();
    clock.install(Some(cfg_120_4_4(0.0, -1e-17)));
    clock.capture_buffer_state_at(0.0, 48_000.0, 64, true);
    let ext = clock.external_clock_at_frame(0).unwrap();
    assert!(
        (0.0..1.0).contains(&ext.bar_phase),
        "phase out of [0, 1): {}",
        ext.bar_phase
    );
}

#[test]
fn invalid_and_extreme_configs_disable_clock() {
    let mut clock = SessionClockState::new();
    for bad in [
        SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 0.0,
            tempo: 0.0,
            numerator: 4,
            denominator: 4,
            next_origin_bar: None,
            next_tempo: None,
            next_numerator: None,
            next_denominator: None,
            next_reset_bar: None,
            restart_epoch: None,
        },
        SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 0.0,
            tempo: 1e308,
            numerator: 4,
            denominator: 4,
            next_origin_bar: None,
            next_tempo: None,
            next_numerator: None,
            next_denominator: None,
            next_reset_bar: None,
            restart_epoch: None,
        },
        SessionClockConfig {
            origin_ms: f64::NAN,
            origin_bar: 0.0,
            tempo: 120.0,
            numerator: 4,
            denominator: 4,
            next_origin_bar: None,
            next_tempo: None,
            next_numerator: None,
            next_denominator: None,
            next_reset_bar: None,
            restart_epoch: None,
        },
        SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 1e300,
            tempo: 120.0,
            numerator: 4,
            denominator: 4,
            next_origin_bar: None,
            next_tempo: None,
            next_numerator: None,
            next_denominator: None,
            next_reset_bar: None,
            restart_epoch: None,
        },
        SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 0.0,
            tempo: 120.0,
            numerator: 0,
            denominator: 4,
            next_origin_bar: None,
            next_tempo: None,
            next_numerator: None,
            next_denominator: None,
            next_reset_bar: None,
            restart_epoch: None,
        },
    ] {
        clock.install(Some(bad));
        assert!(!clock.is_active());
        assert!(clock.bar_at_frame(0).is_none());
    }
}

#[test]
fn slots_until_bar_estimates_samples_and_rejects_overflow_and_nan() {
    let mut clock = SessionClockState::new();
    clock.install(Some(cfg_120_4_4(0.0, 0.0)));
    clock.capture_buffer_state_at(1_000.0, 48_000.0, 256, true); // bar 0.5
    // 0.5 bars left at 120 BPM 4/4 = 1 second = 48_000 samples.
    assert_eq!(clock.slots_until_bar(1.0, 0), Some(48_000));
    assert_eq!(clock.slots_until_bar(0.25, 0), Some(0));
    assert_eq!(clock.slots_until_bar(f64::NAN, 0), None);
    // Far-future bar overflows usize / f64 -> must return None (never Some(0) or usize::MAX).
    assert_eq!(clock.slots_until_bar(1e30, 0), None);
    assert_eq!(clock.slots_until_bar(f64::MAX, 0), None);
}

#[test]
fn the_countdown_to_an_update_ends_where_it_lands() {
    for at_bar in [1.0, 1.25] {
        // Samples the timeline is short of `at_bar` at frame 100.
        for short in [0.4, 1e-3, 5e-5, -5e-5, -0.4] {
            let mut clock = SessionClockState::new();
            clock.install(Some(cfg_120_4_4(0.0, 0.0)));
            let start = at_bar * 96_000.0 - 100.0 - short;
            clock.capture_buffer_state_at(start / 48.0, 48_000.0, 256, true);
            assert_eq!(
                clock.slots_until_bar(at_bar, 0),
                (0..256).find(|&frame| clock.has_landed(at_bar, frame)),
                "{short} samples short of bar {at_bar}"
            );
        }
    }
}

#[test]
fn release_seeds_pll_so_second_callback_never_rewinds() {
    let mut clock = SessionClockState::new();
    clock.install(Some(cfg_120_4_4(0.0, 0.0)));
    clock.request_start_at_bar(2.0);
    // Release callback at t = 4002 ms (bar 2.001), 256 frames (~5.333 ms).
    clock.capture_buffer_state_at(4_002.0, 48_000.0, 256, false);
    assert!(clock.check_pending_start_release());
    let end_1 = clock.bar_at_frame(256).unwrap();
    // Callback 2 wakes early (4004 ms < 4007.333 ms) — must stay monotonic!
    clock.capture_buffer_state_at(4_004.0, 48_000.0, 256, true);
    let start_2 = clock.bar_at_frame(0).unwrap();
    assert!(
        start_2 >= end_1 - 1e-12,
        "second callback rewound: {start_2} < {end_1}"
    );
}

#[test]
fn negative_pre_origin_bar_parks_phase_at_zero() {
    let mut clock = SessionClockState::new();
    clock.install(Some(cfg_120_4_4(1_000.0, 0.0)));
    clock.capture_buffer_state_at(800.0, 48_000.0, 256, false);
    let ext = clock.external_clock_at_frame(0).unwrap();
    assert_eq!(ext.bar_phase, 0.0);
    assert_eq!(ext.bar_index, Some(0));
}

#[test]
fn deferred_tempo_change_holds_old_tempo_until_next_origin_bar() {
    let mut clock = SessionClockState::new();
    // 120 BPM 4/4 (2000 ms/bar) until bar 2.0 (t = 4000 ms), then 240 BPM 4/4 (1000 ms/bar).
    let cfg = SessionClockConfig {
        origin_ms: 0.0,
        origin_bar: 0.0,
        tempo: 120.0,
        numerator: 4,
        denominator: 4,
        next_origin_bar: Some(2.0),
        next_tempo: Some(240.0),
        next_numerator: Some(4),
        next_denominator: Some(4),
        next_reset_bar: None,
        restart_epoch: None,
    };
    assert!((cfg.bar_at_ms(3_000.0) - 1.5).abs() < 1e-9);
    assert!((cfg.bar_at_ms(4_000.0) - 2.0).abs() < 1e-9);
    assert!((cfg.bar_at_ms(4_500.0) - 2.5).abs() < 1e-9);

    clock.install(Some(cfg));
    let meter = TransportMeter::default();

    // Before bar 2.0: must still report 120 BPM and advance at 120 BPM.
    clock.capture_buffer_state_at(3_000.0, 48_000.0, 256, true);
    let ext_before = clock.external_clock_at_frame(0).unwrap();
    assert!((ext_before.bpm - 120.0).abs() < 1e-9);
    assert!((clock.bar_at_frame(0).unwrap() - 1.5).abs() < 1e-9);
    assert_eq!(clock.slots_until_bar(2.0, 0), Some(48_000));
    clock.write_meter(&meter);
    assert!((meter.snapshot().bpm - 120.0).abs() < 1e-9);

    // After bar 2.0 (t = 4500 ms -> bar 2.5 at 240 BPM): switches to 240 BPM.
    clock.capture_buffer_state_at(4_500.0, 48_000.0, 256, true);
    let ext_after = clock.external_clock_at_frame(0).unwrap();
    assert!((ext_after.bpm - 240.0).abs() < 1e-9);
    assert!((clock.bar_at_frame(0).unwrap() - 2.5).abs() < 1e-9);
    clock.write_meter(&meter);
    assert!((meter.snapshot().bpm - 240.0).abs() < 1e-9);
}

#[test]
fn deferred_time_signature_change_switches_at_boundary() {
    let mut clock = SessionClockState::new();
    // 120 BPM 4/4 (2000 ms/bar) until bar 1.0 (t = 2000 ms), then 120 BPM 3/4 (1500 ms/bar).
    clock.install(Some(SessionClockConfig {
        origin_ms: 0.0,
        origin_bar: 0.0,
        tempo: 120.0,
        numerator: 4,
        denominator: 4,
        next_origin_bar: Some(1.0),
        next_tempo: Some(120.0),
        next_numerator: Some(3),
        next_denominator: Some(4),
        next_reset_bar: None,
        restart_epoch: None,
    }));

    clock.capture_buffer_state_at(1_000.0, 48_000.0, 256, false);
    assert!((clock.bar_at_frame(0).unwrap() - 0.5).abs() < 1e-9);
    assert_eq!(
        clock.external_clock_at_frame(0).unwrap().time_signature,
        Some((4, 4))
    );

    clock.capture_buffer_state_at(3_500.0, 48_000.0, 256, false);
    assert!((clock.bar_at_frame(0).unwrap() - 2.0).abs() < 1e-9);
    assert_eq!(
        clock.external_clock_at_frame(0).unwrap().time_signature,
        Some((3, 4))
    );
}

#[test]
fn invalid_deferred_change_is_ignored_without_disabling_clock() {
    let mut clock = SessionClockState::new();
    clock.install(Some(SessionClockConfig {
        origin_ms: 0.0,
        origin_bar: 4.0,
        tempo: 120.0,
        numerator: 4,
        denominator: 4,
        // next_origin_bar < origin_bar -> invalid pending change
        next_origin_bar: Some(2.0),
        next_tempo: Some(180.0),
        next_numerator: Some(4),
        next_denominator: Some(4),
        next_reset_bar: None,
        restart_epoch: None,
    }));
    clock.capture_buffer_state_at(2_000.0, 48_000.0, 256, true);
    assert!((clock.bar_at_frame(0).unwrap() - 5.0).abs() < 1e-9);
    assert!((clock.external_clock_at_frame(0).unwrap().bpm - 120.0).abs() < 1e-9);
}

#[test]
fn quantized_buffer_switch_resets_transport_bar_at_boundary() {
    let mut clock = SessionClockState::new();
    let meter = TransportMeter::default();
    // Playing patch A at 120 BPM 4/4 until bar 4.0 (t = 8000 ms), then switch to
    // patch B at 90 BPM 3/4 restarting transport at bar 0.
    clock.install(Some(SessionClockConfig {
        origin_ms: 0.0,
        origin_bar: 0.0,
        tempo: 120.0,
        numerator: 4,
        denominator: 4,
        next_origin_bar: Some(4.0),
        next_tempo: Some(90.0),
        next_numerator: Some(3),
        next_denominator: Some(4),
        next_reset_bar: Some(true),
        restart_epoch: None,
    }));

    // Before boundary (t = 7000 ms -> bar 3.5): still patch A at bar 3.5, 120 BPM.
    clock.capture_buffer_state_at(7_000.0, 48_000.0, 256, true);
    let before = clock.external_clock_at_frame(0).unwrap();
    assert_eq!(before.bar_index, Some(3));
    assert!((before.bar_phase - 0.5).abs() < 1e-9);
    assert!((before.bpm - 120.0).abs() < 1e-9);
    // Monotonic timeline still counts down accurately to at_bar = 4.0.
    assert_eq!(clock.slots_until_bar(4.0, 0), Some(48_000));

    // At boundary (t = 8000 ms -> timeline bar 4.0): resets external bar to 0.0, 90 BPM 3/4.
    clock.capture_buffer_state_at(8_000.0, 48_000.0, 256, true);
    assert_eq!(clock.slots_until_bar(4.0, 0), Some(0));
    let at_swap = clock.external_clock_at_frame(0).unwrap();
    assert_eq!(at_swap.bar_index, Some(0));
    assert!(at_swap.bar_phase < 1e-9);
    assert!((at_swap.bpm - 90.0).abs() < 1e-9);
    assert_eq!(at_swap.time_signature, Some((3, 4)));
    clock.write_meter(&meter);
    assert!(meter.snapshot().session_bar < 1e-9);

    // 1 bar of 90 BPM 3/4 = 2000 ms later (t = 10000 ms): bar_index 1, phase 0.0.
    clock.capture_buffer_state_at(10_000.0, 48_000.0, 256, true);
    let after = clock.external_clock_at_frame(0).unwrap();
    assert_eq!(after.bar_index, Some(1));
    assert!(after.bar_phase < 1e-9);

    // Installing settled post-switch config (origin_bar = 0 at t = 8000 ms) preserves PLL seamlessly.
    clock.install(Some(SessionClockConfig {
        origin_ms: 8_000.0,
        origin_bar: 0.0,
        tempo: 90.0,
        numerator: 3,
        denominator: 4,
        next_origin_bar: None,
        next_tempo: None,
        next_numerator: None,
        next_denominator: None,
        next_reset_bar: None,
        restart_epoch: None,
    }));
    clock.capture_buffer_state_at(10_010.0, 48_000.0, 256, true);
    let settled = clock.external_clock_at_frame(0).unwrap();
    assert_eq!(settled.bar_index, Some(1));
    assert!(settled.bar_phase < 0.02);
}

#[test]
fn immediate_buffer_switch_reanchor_clears_prior_pll_history() {
    let mut clock = SessionClockState::new();
    // Playing patch A briefly (bar 0.05).
    clock.install(Some(cfg_120_4_4(1_000.0, 0.0)));
    clock.capture_buffer_state_at(1_100.0, 48_000.0, 256, true);
    assert!(clock.bar_at_frame(0).unwrap() >= 0.049);

    // Immediate switch to patch B starting at bar 0 at t = 1320 ms (+220 ms lead).
    clock.install(Some(SessionClockConfig {
        restart_epoch: Some(1),
        ..cfg_120_4_4(1_320.0, 0.0)
    }));
    clock.capture_buffer_state_at(1_100.0, 48_000.0, 256, true);
    assert!(
        clock.bar_at_frame(0).unwrap() < 0.0,
        "immediate switch must snap to pre-origin lead-in instead of PLL-slewing from old patch"
    );
}

#[test]
fn clock_offset_refinement_slews_instead_of_snapping() {
    let mut clock = SessionClockState::new();
    clock.install(Some(cfg_120_4_4(1_000.0, 0.0)));
    clock.capture_buffer_state_at(2_000.0, 48_000.0, 256, true);
    let end_of_first = clock.bar_at_frame(256).unwrap();

    // The guest's offset estimate moves the origin 150 ms: same epoch, same
    // origin bar, within the snap threshold.
    clock.install(Some(cfg_120_4_4(850.0, 0.0)));
    clock.capture_buffer_state_at(2_005.333, 48_000.0, 256, true);
    assert!(
        (clock.bar_at_frame(0).unwrap() - end_of_first).abs() < 1e-12,
        "an offset refinement continues from the last callback's end"
    );
}
