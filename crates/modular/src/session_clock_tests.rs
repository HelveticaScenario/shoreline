use super::*;

fn cfg_120_4_4(origin_ms: f64, origin_bar: f64) -> SessionClockConfig {
    SessionClockConfig {
        origin_ms,
        origin_bar,
        tempo: 120.0,
        numerator: 4,
        denominator: 4,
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
        },
        SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 0.0,
            tempo: 1e308,
            numerator: 4,
            denominator: 4,
        },
        SessionClockConfig {
            origin_ms: f64::NAN,
            origin_bar: 0.0,
            tempo: 120.0,
            numerator: 4,
            denominator: 4,
        },
        SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 1e300,
            tempo: 120.0,
            numerator: 4,
            denominator: 4,
        },
        SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 0.0,
            tempo: 120.0,
            numerator: 0,
            denominator: 4,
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
