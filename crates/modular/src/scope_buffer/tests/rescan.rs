use super::*;

fn triggered_sine() -> ScopeBuffer {
    let mut scope =
        ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Trig)), None, OutputType::Cv, SR);
    push_sine(&mut scope, 220.0, 4.0, 0.0, 0.2);
    scope
}

#[test]
fn a_control_asks_for_a_scan_instead_of_scanning() {
    let mut scope = triggered_sine();
    let before = scope.completed_capture;
    scope.set_trigger_threshold(1.0);
    assert_eq!(
        scope.completed_capture, before,
        "the old capture shows until the scan lands"
    );
    let job = scope.rescan_job().expect("a pending scan");

    let mut mirrors = ScopeMirrors::default();
    mirrors.sync(&scope);
    let from_mirror = scan_for_trigger(mirrors.ring(job.ring_id).unwrap(), &job);
    assert_eq!(from_mirror, scan_for_trigger(&scope.ring, &job));
    scope.finish_rescan(&job, from_mirror);
    assert!(scope.rescan_job().is_none());
    assert_eq!(scope.completed_capture, from_mirror);
    assert!(from_mirror.is_some());
}

#[test]
fn a_capture_the_audio_thread_completes_meanwhile_wins() {
    let mut scope = triggered_sine();
    scope.set_trigger_threshold(1.0);
    let job = scope.rescan_job().unwrap();
    let found = scan_for_trigger(&scope.ring, &job);
    push_sine(&mut scope, 220.0, 4.0, 0.0, 0.05);
    let live = scope.completed_capture;
    assert_ne!(live, found, "the audio thread completed a newer capture");
    scope.finish_rescan(&job, found);
    assert_eq!(scope.completed_capture, live);
}

#[test]
fn a_scan_across_a_gap_waits_for_the_next_round() {
    let mut scope = triggered_sine();
    scope.set_trigger_threshold(1.0);
    let job = scope.rescan_job().unwrap();
    let found = scan_for_trigger(&scope.ring, &job);
    scope.resync();
    scope.finish_rescan(&job, found);
    assert!(
        scope.rescan_job().is_some(),
        "the request stays for a scan of the new ring"
    );
}

#[test]
fn leaving_trig_drops_a_pending_scan() {
    let mut scope = triggered_sine();
    scope.set_trigger_threshold(1.0);
    scope.set_trigger_mode("roll");
    assert!(scope.rescan_job().is_none());
}
