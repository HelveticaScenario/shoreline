use super::*;

#[test]
fn default_timebase_stays_steady_and_one_shot_auto_snaps_to_signal() {
    // Default CV scope starts at a steady 500 ms in ROLL mode and does NOT jump on its own.
    let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
    push_sine(&mut scope, 261.63, 5.0, 0.0, 0.5);
    let before = scope.compute_stats();
    assert_eq!(before.active_mode, ScopeActiveMode::Roll);
    assert!(
        (before.ms_per_frame - 500.0).abs() < 1.0,
        "default CV timebase must stay steady at 500 ms until Auto is clicked, got {}",
        before.ms_per_frame
    );
    let hz = before
        .detected_hz
        .expect("detected Hz for C4 at default 500 ms");
    assert!((hz - 261.63).abs() < 2.0, "expected ~261.63 Hz, got {hz}");

    // Recommended timebase for C4 (3.82 ms * 3 = 11.5 ms) snaps to 10 ms.
    assert!(matches!(
        scope.recommended_timebase(),
        SharedTimebaseTarget::AudioPeriodic(ms) if (ms - 10.0).abs() < 0.1
    ));

    // 440 Hz unipolar sine [0, 5] at 10 ms: threshold is manual (0 V by default,
    // does not auto-shift to midpoint), and set_trigger_threshold moves it to +2.5 V.
    let mut unipolar =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    push_sine(&mut unipolar, 440.0, 2.5, 2.5, 0.2);
    assert!((unipolar.compute_stats().trigger_level.unwrap() - 0.0).abs() < 1e-4);

    let job = unipolar.set_trigger_threshold(2.5);
    unipolar.settle_scan(job);
    push_sine(&mut unipolar, 440.0, 2.5, 2.5, 0.5);
    let ustats = unipolar.compute_stats();
    assert_eq!(ustats.active_mode, ScopeActiveMode::Trig);
    assert!((ustats.trigger_level.unwrap() - 2.5).abs() < 1e-4);
    let uhz = ustats.detected_hz.expect("detected Hz for 440 Hz unipolar");
    assert!((uhz - 440.0).abs() < 1.0);

    // High-frequency 2000 Hz wave recommends 1 ms or 2 ms zoomed window.
    let mut high = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
    push_sine(&mut high, 2000.0, 3.0, 0.0, 0.4);
    assert!(matches!(
        high.recommended_timebase(),
        SharedTimebaseTarget::AudioPeriodic(ms) if ms <= 2.0
    ));
}

#[test]
fn high_sr_empty_auto_freeze_and_inf_inputs_stay_finite() {
    // 1. 384 kHz sample rate (> SCOPE_RING_CAPACITY) must not panic in auto_range_extrema.
    let mut high_sr = ScopeBuffer::new_with_options(10, None, None, OutputType::Cv, 384_000.0);
    for i in 0..256 {
        high_sr.push((i as f32 * 0.1).sin() * 3.0);
    }
    let ext = high_sr.auto_range_extrema().expect("extrema at 384 kHz");
    assert!(ext.0 < -2.5 && ext.1 > 2.5);

    // 2. Auto over no lanes chooses nothing.
    let empty = auto_scale_group(&[], None, &mut HashMap::new());
    assert_eq!(empty.ms, None);
    assert_eq!(empty.division, None);
    assert_eq!(empty.trigger_mode, None);
    assert_eq!(empty.range_min, None);

    // 3. transfer_history_from frozen SINGLE -> ROLL must NOT freeze the new ROLL buffer.
    let mut single =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Single)), None, OutputType::Cv, SR);
    push_sine(&mut single, 440.0, 5.0, 0.0, 0.05);
    single.frozen = true;
    let mut roll = ScopeBuffer::new_with_options(10, None, None, OutputType::Cv, SR);
    roll.transfer_history_from(&mut single, true);
    assert!(!roll.frozen);
    roll.push(2.5);
    assert_eq!(roll.total_written, 1);

    // 4. SINGLE master/follower lockstep freezes on the exact same 262,144th sample.
    let mut m =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Single)), None, OutputType::Cv, SR);
    let mut f =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Single)), None, OutputType::Cv, SR);
    for i in 0..(SCOPE_RING_CAPACITY + 500) {
        let v = (std::f32::consts::TAU * 220.0 * (i as f32 / SR)).sin() * 5.0;
        let step = m.push_as_master(v);
        f.push_as_follower(v, step);
    }
    assert!(m.frozen && f.frozen);
    assert_eq!(m.total_written, f.total_written);

    // 5. Inf samples must not fire a trigger edge or produce NaN trigger_offset.
    let mut inf_scope =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    inf_scope.push(-2.0);
    inf_scope.push(-2.0);
    inf_scope.push(f32::NEG_INFINITY);
    inf_scope.push(f32::INFINITY);
    let inf_stats = inf_scope.compute_stats();
    assert!(inf_stats.trigger_offset.is_finite());
    assert_eq!(inf_stats.active_mode, ScopeActiveMode::Wait);

    // 6. The first crossing records no interval: nothing came before it.
    let mut fresh = ScopeBuffer::new_with_options(500, None, None, OutputType::Cv, SR);
    for _ in 0..10 {
        fresh.push(-3.0);
    }
    fresh.push(3.0);
    assert_eq!(fresh.last_interval_ms(), None);

    // 7. Headless raw_full_rate scope stays undecimated at 96 kHz / 40 ms (3840 samples).
    let mut eq_scope = ScopeBuffer::new_with_options(40, None, None, OutputType::Cv, 96_000.0);
    eq_scope.set_raw_full_rate(true);
    for i in 0..4000 {
        eq_scope.push((i as f32 * 0.05).sin());
    }
    let (buf, eq_stats) = eq_scope.snapshot();
    assert_eq!(buf.len(), 3840);
    assert!(eq_stats.envelope_min.is_none());
    assert!(eq_stats.envelope_max.is_none());
}

#[test]
fn auto_scale_group_aligns_poly_and_silent_lanes_and_lfo_to_bar() {
    let make_key = |lane: u32| ScopeBufferKey {
        module_id: "osc".into(),
        port_name: "output".into(),
        lane,
        side: None,
        ms_per_frame: 0,
        trigger_threshold: Some((0, ScopeMode::Trig)),
        timebase_division: None,
        trigger_source: None,
        headless: None,
    };
    let keys = vec![make_key(0), make_key(1), make_key(2)];
    let mut scopes: HashMap<ScopeBufferKey, ScopeBuffer> = keys
        .iter()
        .map(|k| {
            (
                k.clone(),
                ScopeBuffer::new_with_options(
                    50,
                    Some((0, ScopeMode::Trig)),
                    None,
                    OutputType::Cv,
                    SR,
                ),
            )
        })
        .collect();

    // Feed C3 (130.81 Hz -> 20 ms), B3 (246.94 Hz -> 10 ms), and silence (0V).
    let total = (SR * 0.4) as usize;
    for i in 0..total {
        let t = i as f32 / SR;
        scopes
            .get_mut(&keys[0])
            .unwrap()
            .push((std::f32::consts::TAU * 130.81 * t).sin() * 5.0);
        scopes
            .get_mut(&keys[1])
            .unwrap()
            .push((std::f32::consts::TAU * 246.94 * t).sin() * 5.0);
        scopes.get_mut(&keys[2]).unwrap().push(0.0);
    }

    // Until Auto runs, all three hold 50 ms.
    for k in &keys {
        assert!((scopes[k].compute_stats().ms_per_frame - 50.0).abs() < 0.1);
    }

    // One-shot Auto picks widest active audio window (20 ms) + TRIG at 0 V.
    let result = auto_scale_group(&keys, None, &mut scopes);
    assert_eq!(result.ms, Some(20.0));
    assert_eq!(result.division, None);
    assert_eq!(result.trigger_mode.as_deref(), Some("trig"));
    assert_eq!(result.trigger_threshold, Some(0.0));
    for (idx, k) in keys.iter().enumerate() {
        let stats = scopes[k].compute_stats();
        assert!(
            (stats.ms_per_frame - 20.0).abs() < 0.1,
            "lane {idx} expected 20 ms, got {}",
            stats.ms_per_frame
        );
    }

    // Now feed a 0.5 Hz LFO on all lanes and click Auto again -> snaps to 1 bar + ROLL.
    let lfo_total = (SR * 2.5) as usize;
    for i in 0..lfo_total {
        let v = (std::f32::consts::TAU * 0.5 * (i as f32 / SR)).sin() * 5.0;
        for k in &keys {
            scopes.get_mut(k).unwrap().push(v);
        }
    }
    let slow_res = auto_scale_group(&keys, None, &mut scopes);
    assert_eq!(slow_res.ms, None);
    assert_eq!(slow_res.division.as_deref(), Some("bar"));
    assert_eq!(slow_res.trigger_mode.as_deref(), Some("roll"));
    assert_eq!(slow_res.trigger_threshold, None);
    for k in &keys {
        let stats = scopes[k].compute_stats();
        assert_eq!(stats.timebase_label.as_deref(), Some("1 bar"));
        assert_eq!(stats.active_mode, ScopeActiveMode::Roll);
    }
}

#[test]
fn aperiodic_noise_reports_unknown_frequency_and_sane_auto_timebase() {
    let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
    let mut rng: u32 = 0x1234_5678;
    let n = (SR * 0.25) as usize;
    for _ in 0..n {
        // xorshift32 white noise in [-5, +5] V
        rng ^= rng << 13;
        rng ^= rng >> 17;
        rng ^= rng << 5;
        let sample = ((rng as f32 / u32::MAX as f32) * 2.0 - 1.0) * 5.0;
        scope.push(sample);
    }
    let stats = scope.compute_stats();
    assert!(
        stats.detected_hz.is_none(),
        "white noise should report unknown frequency, got {:?}",
        stats.detected_hz
    );
    assert_eq!(
        scope.recommended_timebase(),
        SharedTimebaseTarget::AudioAperiodic(AUTO_APERIODIC_AUDIO_MS),
    );

    // Unipolar audio [1, 8] V: AUTO chooses TRIG at midpoint ~4.5 V.
    let key = ScopeBufferKey {
        module_id: "u".into(),
        port_name: "output".into(),
        lane: 0,
        side: None,
        ms_per_frame: 0,
        trigger_threshold: None,
        timebase_division: None,
        trigger_source: None,
        headless: None,
    };
    let mut uni = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
    push_sine(&mut uni, 261.63, 3.5, 4.5, 0.3);
    let mut map = HashMap::from([(key.clone(), uni)]);
    let res = auto_scale_group(std::slice::from_ref(&key), None, &mut map);
    assert_eq!(res.ms, Some(10.0));
    assert_eq!(res.trigger_mode.as_deref(), Some("trig"));
    assert!((res.trigger_threshold.unwrap() - 4.5).abs() < 0.1);
    assert_eq!(map[&key].compute_stats().active_mode, ScopeActiveMode::Trig);

    // White noise: AUTO chooses 20 ms ROLL (not TRIG).
    let mut noise_map = HashMap::from([(key.clone(), scope)]);
    let nres = auto_scale_group(std::slice::from_ref(&key), None, &mut noise_map);
    assert_eq!(nres.ms, Some(20.0));
    assert_eq!(nres.trigger_mode.as_deref(), Some("roll"));
    assert_eq!(
        noise_map[&key].compute_stats().active_mode,
        ScopeActiveMode::Roll
    );
}

#[test]
fn auto_scale_reports_full_bar_range_extrema_for_percussive_signal_even_during_quiet_tail() {
    let key = ScopeBufferKey {
        module_id: "perc".into(),
        port_name: "output".into(),
        lane: 0,
        side: None,
        ms_per_frame: 0,
        trigger_threshold: Some((0, ScopeMode::Trig)),
        timebase_division: None,
        trigger_source: None,
        headless: None,
    };
    let mut scope =
        ScopeBuffer::new_with_options(500, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    scope.set_transport(120.0, 4); // 1 bar = 2.0 s

    // 1.0 s percussive decay: starts at +/-9.5 V and decays to ~+/-0.4 V at the tail.
    let total = SR as usize;
    for n in 0..total {
        let t = n as f32 / SR;
        let env = (-3.2 * t).exp();
        let v = 9.5 * env * (std::f32::consts::TAU * 261.63 * t).sin();
        scope.push(v);
    }

    let mut map = HashMap::from([(key.clone(), scope)]);
    let res = auto_scale_group(std::slice::from_ref(&key), None, &mut map);
    assert_eq!(res.ms, Some(10.0));
    assert_eq!(res.trigger_mode.as_deref(), Some("trig"));
    // The zoomed 10 ms frame sits in the quiet decay tail (< 1 V),
    // while `range_min`/`range_max` preserves the full +/-9.5 V bar peak (snapped to +/-10 V).
    let tail_stats = map[&key].compute_stats();
    assert!(
        tail_stats.max < 1.0,
        "expected quiet tail, got {}",
        tail_stats.max
    );
    assert_eq!(res.range_min, Some(-10.0));
    assert_eq!(res.range_max, Some(10.0));

    // After 2.2 s of a quieter +/-1.5 V signal, the old 9.5 V peak leaves the 1-bar window
    // and range snaps down to +/-2 V.
    push_sine(map.get_mut(&key).unwrap(), 261.63, 1.5, 0.0, 2.2);
    let quiet_res = auto_scale_group(std::slice::from_ref(&key), None, &mut map);
    assert_eq!(quiet_res.range_min, Some(-2.0));
    assert_eq!(quiet_res.range_max, Some(2.0));
}

#[test]
fn compute_auto_range_snaps_observed_gate_and_silent_bounds() {
    use crate::scope_buffer::auto_scale::compute_auto_range;

    // Observed bipolar and unipolar signals
    assert_eq!(
        compute_auto_range(Some((-4.5, 4.5)), None, false),
        (-5.0, 5.0)
    );
    assert_eq!(
        compute_auto_range(Some((-0.7, 0.8)), None, false),
        (-1.0, 1.0)
    );
    assert_eq!(
        compute_auto_range(Some((0.0, 4.8)), None, false),
        (0.0, 5.0)
    );
    assert_eq!(
        compute_auto_range(Some((-12.0, 14.0)), None, false),
        (-20.0, 20.0)
    );

    // Gate/trigger outputs default to [0, 5] or larger snapped peak
    assert_eq!(compute_auto_range(Some((0.0, 0.0)), None, true), (0.0, 5.0));
    assert_eq!(
        compute_auto_range(Some((0.0, 8.0)), None, true),
        (0.0, 10.0)
    );

    // Silent signals fall back to settled bounds or [-5, 5]
    assert_eq!(
        compute_auto_range(Some((0.0, 0.0)), Some((0.0, 1.0)), false),
        (0.0, 1.0)
    );
    assert_eq!(
        compute_auto_range(Some((0.0, 0.0)), Some((-10.0, 10.0)), false),
        (-10.0, 10.0)
    );
    assert_eq!(compute_auto_range(None, None, false), (-5.0, 5.0));
}

#[test]
fn yin_does_not_clamp_below_floor_allowing_accurate_f2_bass_detection() {
    // F2 = 87.31 Hz has period 549.8 samples at 48 kHz (> YIN max_tau = 512).
    // YIN must return None rather than clamping to tau = 511 (~93.9 Hz F#2),
    // letting the periodic crossing fallback report ~87.31 Hz accurately.
    let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
    push_sine(&mut scope, 87.31, 5.0, 0.0, 0.3);
    let stats = scope.compute_stats();
    let hz = stats.detected_hz.expect("F2 bass pitch should detect");
    assert!(
        (hz - 87.31).abs() < 1.5,
        "expected ~87.31 Hz (F2), got {hz} Hz"
    );
}
