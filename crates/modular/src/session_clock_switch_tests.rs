//! The session clock across a quantized buffer switch that restarts the
//! transport, driven with the configs and `at_bar` the host commits
//! (pinned by `src/main/session/__tests__/resetSwitchAtBar.test.ts`).

use super::*;

const SAMPLE_RATE: f32 = 48_000.0;
const FRAMES: usize = 256;
const CALLBACK_MS: f64 = FRAMES as f64 * 1_000.0 / SAMPLE_RATE as f64;

/// Host wall time at which patch A's transport sits at bar 0.
const A_ORIGIN_MS: f64 = 1_000_220.0;
/// Bar 4 of patch A at 120 BPM 4/4, where the switch to B lands.
const SWITCH_MS: f64 = A_ORIGIN_MS + 8_000.0;
/// When the host commits the edit to B, 100 ms after the switch.
const EDIT_MS: f64 = SWITCH_MS + 100.0;
/// One bar of B at 90 BPM 3/4.
const B_BAR_MS: f64 = 2_000.0;

fn rate(tempo: f64, numerator: u32, denominator: u32) -> SessionClockConfig {
    SessionClockConfig {
        origin_ms: 0.0,
        origin_bar: 0.0,
        tempo,
        numerator,
        denominator,
        next_origin_bar: None,
        next_tempo: None,
        next_numerator: None,
        next_denominator: None,
        next_reset_bar: None,
        restart_epoch: None,
    }
}

/// Patch A at 120 BPM 4/4, switching to B at 90 BPM 3/4 on bar 4 and
/// restarting the transport there.
fn switching_config() -> SessionClockConfig {
    SessionClockConfig {
        origin_ms: A_ORIGIN_MS,
        next_origin_bar: Some(4.0),
        next_tempo: Some(90.0),
        next_numerator: Some(3),
        next_denominator: Some(4),
        next_reset_bar: Some(true),
        restart_epoch: None,
        ..rate(120.0, 4, 4)
    }
}

/// The host's clock once it has settled the switch.
fn settled_config() -> SessionClockConfig {
    SessionClockConfig {
        origin_ms: SWITCH_MS,
        ..rate(90.0, 3, 4)
    }
}

fn transport_bar(clock: &SessionClockState, frame: usize) -> f64 {
    let ext = clock.external_clock_at_frame(frame).unwrap();
    ext.bar_index.unwrap() as f64 + ext.bar_phase
}

#[test]
fn queued_update_after_reset_switch_lands_on_its_reset_relative_bar() {
    let mut clock = SessionClockState::new();
    let meter = TransportMeter::default();
    clock.install(Some(switching_config()));
    // The host computes this from the settled clock: 100 ms into B's first
    // bar plus its 220 ms lead rounds up to bar 1.
    let at_bar = 1.0;
    let bars_per_frame = 1_000.0 / (B_BAR_MS * SAMPLE_RATE as f64);

    let mut now_ms = A_ORIGIN_MS + 7_000.0;
    let mut installed = false;
    let mut prev_end: Option<f64> = None;
    let mut swap = None;
    while swap.is_none() && now_ms < SWITCH_MS + 3.0 * B_BAR_MS {
        if !installed && now_ms >= EDIT_MS {
            // The engine installs the clock before it queues the update.
            clock.install(Some(settled_config()));
            installed = true;
        }
        clock.capture_buffer_state_at(now_ms, SAMPLE_RATE, FRAMES, true);
        clock.write_meter(&meter);

        if now_ms >= SWITCH_MS + CALLBACK_MS {
            // From the switch on, the transport counts B's bars from 0 and
            // never jumps, whichever config is installed.
            let start = transport_bar(&clock, 0);
            assert!(start < at_bar + 0.01, "transport bar {start} at {now_ms}");
            assert!((meter.snapshot().session_bar - start).abs() < 1e-9);
            if let Some(prev_end) = prev_end {
                assert!(
                    (start - prev_end).abs() < 1e-3,
                    "transport jumped from {prev_end} to {start} at {now_ms}"
                );
            }
            prev_end = Some(transport_bar(&clock, FRAMES));
        }

        if installed {
            let predicted = clock.slots_until_bar(at_bar, 0).unwrap();
            // The scan `scan_for_swap` makes over this callback.
            if let Some(frame) = (0..FRAMES).find(|&f| clock.has_landed(at_bar, f)) {
                assert_eq!(predicted, frame);
                swap = Some((now_ms, frame));
            }
        }
        now_ms += CALLBACK_MS;
    }

    let (callback_ms, frame) = swap.expect("the update never landed");
    let swap_ms = callback_ms + frame as f64 * CALLBACK_MS / FRAMES as f64;
    assert!(
        (swap_ms - (SWITCH_MS + B_BAR_MS)).abs() < 1.0,
        "landed {} ms from B's bar 1",
        swap_ms - (SWITCH_MS + B_BAR_MS)
    );
    let landing = clock.external_clock_at_frame(frame).unwrap();
    assert_eq!(landing.bar_index, Some(1));
    assert!(landing.bar_phase < 2.0 * bars_per_frame);
    assert!((landing.bpm - 90.0).abs() < 1e-9);
    assert_eq!(landing.time_signature, Some((3, 4)));
}

#[test]
fn a_tempo_change_after_the_switch_keeps_the_transport_continuous() {
    let mut clock = SessionClockState::new();
    clock.install(Some(switching_config()));
    let mut now_ms = SWITCH_MS - 500.0;
    while now_ms < SWITCH_MS + 0.5 * B_BAR_MS {
        clock.capture_buffer_state_at(now_ms, SAMPLE_RATE, FRAMES, true);
        now_ms += CALLBACK_MS;
    }
    let end = transport_bar(&clock, FRAMES);

    // The host moved the tempo 50 ms before this engine hears of it.
    let moved_ms = now_ms - 50.0;
    clock.install(Some(SessionClockConfig {
        origin_ms: moved_ms,
        origin_bar: (moved_ms - SWITCH_MS) / B_BAR_MS,
        ..rate(60.0, 3, 4)
    }));
    clock.capture_buffer_state_at(now_ms, SAMPLE_RATE, FRAMES, true);
    let start = transport_bar(&clock, 0);
    assert!(
        (start - end).abs() < 1e-9,
        "transport jumped from {end} to {start}"
    );
}

#[test]
fn a_cancelled_switch_after_a_tempo_change_keeps_the_transport_continuous() {
    let mut clock = SessionClockState::new();
    clock.install(Some(switching_config()));
    let now_ms = SWITCH_MS - 500.0;
    clock.capture_buffer_state_at(now_ms, SAMPLE_RATE, FRAMES, true);
    let end = transport_bar(&clock, FRAMES);
    clock.install(Some(SessionClockConfig {
        origin_ms: A_ORIGIN_MS + 2_000.0,
        origin_bar: 1.0,
        ..rate(120.0, 4, 4)
    }));
    clock.capture_buffer_state_at(now_ms + CALLBACK_MS + 3.0, SAMPLE_RATE, FRAMES, true);
    let start = transport_bar(&clock, 0);
    assert!((start - end).abs() < 1e-9, "jumped from {end} to {start}");
}
