use super::*;

#[test]
fn roll_trace_ends_with_newest_written_sample_and_reports_written_samples() {
    let mut scope = ScopeBuffer::new_with_options(0, None, Some("bar"), OutputType::Trig, SR);
    let first_n = (2.5 * SR) as usize;
    let second_n = (0.5 * SR) as usize;
    for _ in 0..first_n {
        scope.push(4.0);
    }
    for _ in 0..second_n {
        scope.push(-1.0);
    }
    let (buf, stats) = scope.snapshot();
    assert_eq!(stats.written_samples, (first_n + second_n) as f64);
    assert!((buf[buf.len() - 1] - (-1.0)).abs() < 1e-4);
}

#[test]
fn set_timebase_override_pins_fixed_ms_and_musical_divisions() {
    let mut scope =
        ScopeBuffer::new_with_options(0, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    let job = scope.set_timebase_override(Some(50.0), None);
    scope.settle_scan(job);
    push_sine(&mut scope, 261.63, 5.0, 0.0, 0.4);
    let pinned = scope.compute_stats();
    assert!((pinned.ms_per_frame - 50.0).abs() < 0.1);
    assert_eq!(pinned.timebase_label, None);

    let job = scope.set_timebase_override(None, Some("beat"));
    scope.settle_scan(job);
    scope.set_transport(120.0, 4);
    let beat120 = scope.compute_stats();
    assert_eq!(beat120.timebase_label.as_deref(), Some("1 beat"));
    assert!((beat120.ms_per_frame - 500.0).abs() < 1.0);

    scope.set_transport(60.0, 4);
    let beat60 = scope.compute_stats();
    assert_eq!(beat60.timebase_label.as_deref(), Some("1 beat"));
    assert!((beat60.ms_per_frame - 1000.0).abs() < 1.0);
}

#[test]
fn retroactive_timebase_zoom_in_roll_mode_needs_no_refill() {
    let mut scope = ScopeBuffer::new_with_options(0, None, Some("bar"), OutputType::Cv, SR);
    scope.set_transport(120.0, 4);
    // Push 2 seconds (1 bar) of C4 sine.
    push_sine(&mut scope, 261.63, 5.0, 0.0, 2.0);
    let bar_stats = scope.compute_stats();
    assert!((bar_stats.ms_per_frame - 2000.0).abs() < 1.0);
    assert!(bar_stats.envelope_max.is_some());

    // Immediately zoom to 10 ms without pushing a single extra sample!
    let job = scope.set_timebase_override(Some(10.0), None);
    scope.settle_scan(job);
    let (zoom_buf, zoom_stats) = scope.snapshot();
    assert!((zoom_stats.ms_per_frame - 10.0).abs() < 0.1);
    assert!(zoom_stats.envelope_max.is_none());
    assert_eq!(zoom_buf.len(), 480);
    assert!((zoom_stats.max - 5.0).abs() < 0.05);
    assert!((zoom_stats.min - (-5.0)).abs() < 0.05);
}

#[test]
fn partial_buffer_reports_valid_column_span_without_stretching_or_zero_padding() {
    // 1. ROLL decimated: 0.5 s of [2, 8] V sine viewed at 2000 ms -> right 1/4 only (768..1024).
    let mut roll = ScopeBuffer::new_with_options(500, None, None, OutputType::Cv, SR);
    push_sine(&mut roll, 261.63, 3.0, 5.0, 0.5);
    let job = roll.set_timebase_override(Some(2000.0), None);
    roll.settle_scan(job);
    let roll_stats = roll.compute_stats();
    assert_eq!(roll_stats.active_mode, ScopeActiveMode::Roll);
    assert_eq!(roll_stats.display_samples, 1024);
    assert_eq!(roll_stats.valid_start, 768);
    assert_eq!(roll_stats.valid_end, 1024);
    assert!(
        roll_stats.min >= 1.9 && roll_stats.max <= 8.1,
        "uncaptured region must not pollute min/max with 0 V: [{}, {}]",
        roll_stats.min,
        roll_stats.max
    );

    // 2. TRIG decimated while paused: 0.5 s at 10 ms TRIG -> zoom out to 2000 ms -> left ~1/4.
    let mut trig =
        ScopeBuffer::new_with_options(10, Some((5000, ScopeMode::Trig)), None, OutputType::Cv, SR);
    push_sine(&mut trig, 261.63, 3.0, 5.0, 0.5);
    let job = trig.set_timebase_override(Some(2000.0), None);
    trig.settle_scan(job);
    let trig_stats = trig.compute_stats();
    assert_eq!(trig_stats.active_mode, ScopeActiveMode::Trig);
    assert_eq!(trig_stats.display_samples, 1024);
    assert_eq!(trig_stats.valid_start, 0);
    assert!(
        (250..=256).contains(&trig_stats.valid_end),
        "expected ~1/4 of 1024 cols, got {}",
        trig_stats.valid_end
    );
    assert!(trig_stats.min >= 1.9 && trig_stats.max <= 8.1);

    // 3. SINGLE decimated: capture 0.5 s, stop, zoom out to 2000 ms -> left ~1/4.
    let mut single = ScopeBuffer::new_with_options(
        500,
        Some((5000, ScopeMode::Single)),
        None,
        OutputType::Cv,
        SR,
    );
    push_sine(&mut single, 261.63, 3.0, 5.0, 0.51);
    assert_eq!(single.compute_stats().active_mode, ScopeActiveMode::Single);
    let job = single.set_timebase_override(Some(2000.0), None);
    single.settle_scan(job);
    let single_stats = single.compute_stats();
    assert_eq!(single_stats.active_mode, ScopeActiveMode::Single);
    assert_eq!(single_stats.display_samples, 1024);
    assert_eq!(single_stats.valid_start, 0);
    assert!(
        (254..=265).contains(&single_stats.valid_end),
        "expected ~1/4 of 1024 cols, got {}",
        single_stats.valid_end
    );
    assert!(single_stats.min >= 1.9 && single_stats.max <= 8.1);

    // 4. Full-rate partial (5 ms in 20 ms = 240 / 960 samples): ROLL right-aligned.
    let mut short_roll = ScopeBuffer::new_with_options(20, None, None, OutputType::Cv, SR);
    push_sine(&mut short_roll, 440.0, 3.0, 5.0, 0.005);
    let short_stats = short_roll.compute_stats();
    assert!(short_stats.envelope_max.is_none());
    assert_eq!(short_stats.display_samples, 960);
    assert_eq!(short_stats.valid_start, 720);
    assert_eq!(short_stats.valid_end, 960);
    assert!(short_stats.min >= 1.9 && short_stats.max <= 8.1);

    // 5. WAIT / ARM with no crossing reports an empty valid span (0..0).
    let mut wait =
        ScopeBuffer::new_with_options(20, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    push_sine(&mut wait, 261.63, 3.0, 5.0, 0.05);
    let wait_stats = wait.compute_stats();
    assert_eq!(wait_stats.active_mode, ScopeActiveMode::Wait);
    assert_eq!(wait_stats.valid_start, 0);
    assert_eq!(wait_stats.valid_end, 0);
}

#[test]
fn timebases_longer_than_the_ring_fill_the_whole_trace() {
    // A 1-bar gate scope at 120 BPM spans 384,000 samples at 192 kHz, more
    // than the ring holds: the window is the ring, and a full ring fills it.
    let sr = 192_000.0;
    let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Gate, sr);
    scope.set_transport(120.0, 4);
    for n in 0..SCOPE_RING_CAPACITY + 1000 {
        scope.push(if n % 2 == 0 { 5.0 } else { 0.0 });
    }
    let stats = scope.compute_stats();
    let ring_ms = SCOPE_RING_CAPACITY as f64 / sr as f64 * 1000.0;
    assert!((stats.ms_per_frame - ring_ms).abs() < 0.01);
    assert_eq!(stats.valid_start, 0);
    assert_eq!(stats.valid_end, stats.display_samples);

    // The longest manual timebase at 48 kHz is capped the same way.
    let mut manual = ScopeBuffer::new_with_options(10_000, None, None, OutputType::Cv, SR);
    for _ in 0..SCOPE_RING_CAPACITY {
        manual.push(1.0);
    }
    let stats = manual.compute_stats();
    assert!((stats.ms_per_frame - SCOPE_RING_CAPACITY as f64 / SR as f64 * 1000.0).abs() < 0.01);
    assert_eq!(stats.valid_start, 0);
    assert_eq!(stats.valid_end, stats.display_samples);
}
