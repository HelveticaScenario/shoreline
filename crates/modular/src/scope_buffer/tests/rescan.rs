use super::*;

fn triggered_sine() -> ScopeBuffer {
    let mut scope =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    push_sine(&mut scope, 220.0, 4.0, 0.0, 0.2);
    scope
}

#[test]
fn a_control_returns_a_scan_job_instead_of_scanning_inline() {
    let mut scope = triggered_sine();
    let before = scope.completed_capture;
    let job = scope.set_trigger_threshold(1.0).expect("a scan job");
    assert_eq!(
        scope.completed_capture, before,
        "the old capture shows until the scan lands"
    );

    let mut mirrors = ScopeMirrors::default();
    mirrors.sync(&scope);
    let from_mirror = scan_for_trigger(mirrors.ring(job.ring_id).unwrap(), &job);
    assert_eq!(from_mirror, scan_for_trigger(&scope.ring, &job));
    scope.finish_scan(&job, from_mirror);
    assert_eq!(scope.completed_capture, from_mirror);
    assert!(from_mirror.is_some());
}

#[test]
fn a_capture_the_audio_thread_completes_meanwhile_wins() {
    let mut scope = triggered_sine();
    let job = scope.set_trigger_threshold(1.0).unwrap();
    let found = scan_for_trigger(&scope.ring, &job);
    push_sine(&mut scope, 220.0, 4.0, 0.0, 0.05);
    let live = scope.completed_capture;
    assert_ne!(live, found, "the audio thread completed a newer capture");
    scope.finish_scan(&job, found);
    assert_eq!(scope.completed_capture, live);
}

#[test]
fn a_scan_across_a_gap_is_ignored() {
    let mut scope = triggered_sine();
    let job = scope.set_trigger_threshold(1.0).unwrap();
    let found = scan_for_trigger(&scope.ring, &job);
    scope.resync();
    let before = scope.completed_capture;
    scope.finish_scan(&job, found);
    assert_eq!(scope.completed_capture, before);
}

#[test]
fn leaving_trig_ignores_an_in_flight_scan() {
    let mut scope = triggered_sine();
    let job = scope.set_trigger_threshold(1.0).unwrap();
    let found = scan_for_trigger(&scope.ring, &job);
    assert!(scope.set_trigger_mode("roll").is_none());
    scope.finish_scan(&job, found);
    assert!(scope.completed_capture.is_none());
}
