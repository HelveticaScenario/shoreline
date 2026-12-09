//! Prepares a patch graph for the engine against the patch it replaces: pairs
//! its modules with the playing patch's so their state carries over, keeps
//! its video taps on their slots, and decides whether it restarts the
//! transport. Everything here runs on the main thread.

mod hungarian;
mod similarity;
mod tap_slots;

use std::collections::{HashMap, VecDeque};
use std::sync::OnceLock;

use modular_core::types::{ModuleIdRemap, PatchGraph};

use similarity::{ReconcileOptions, reconcile};
pub(crate) use tap_slots::TapPlacement;

/// Submissions older than this can no longer be the playing patch.
const MAX_SUBMISSIONS: usize = 16;

/// A patch the engine accepted, applied or still queued.
pub(crate) struct Submission {
    pub(crate) graph: PatchGraph,
    pub(crate) source_id: Option<String>,
    pub(crate) update_id: u64,
}

/// The patches submitted to the engine, which the next update is prepared
/// against.
///
/// The engine discards a queued update when another arrives and applies the
/// newer one against the patch that is playing, so what a new update replaces
/// is the latest submission the engine has applied, found from the applied id
/// the engine reports. A cancel only takes effect if the audio thread discards
/// the update before its trigger fires, so `resolve` drops the submission the
/// engine reports as cancelled.
#[derive(Default)]
pub(crate) struct SubmittedPatches {
    submissions: VecDeque<Submission>,
}

impl SubmittedPatches {
    /// The submission playing once the engine has applied updates up to this id.
    pub(crate) fn baseline(&self, last_applied_update_id: u64) -> Option<&Submission> {
        self.submissions
            .iter()
            .rev()
            .find(|s| s.update_id <= last_applied_update_id)
    }

    /// Forget a submission the engine reports as cancelled.
    pub(crate) fn resolve(&mut self, last_cancelled_update_id: u64) {
        self.submissions
            .retain(|s| s.update_id != last_cancelled_update_id);
    }

    pub(crate) fn record(&mut self, submission: Submission) {
        self.submissions.push_back(submission);
        if self.submissions.len() > MAX_SUBMISSIONS {
            self.submissions.pop_front();
        }
    }

    /// The engine holds no patch any more.
    pub(crate) fn clear(&mut self) {
        self.submissions.clear();
    }
}

/// A graph made ready to submit, and what was decided for it.
pub(crate) struct Plan {
    /// The graph with its module remaps set and its taps placed.
    pub(crate) graph: PatchGraph,
    pub(crate) reset_clock: bool,
    /// Each module of the replaced patch carried over under a new id, old id to new.
    pub(crate) module_id_remap: HashMap<String, String>,
    pub(crate) taps: Vec<TapPlacement>,
    /// The update this one was prepared against, when its modules and taps carry over.
    pub(crate) replaces_update_id: Option<u64>,
}

fn env_f64(name: &str) -> Option<f64> {
    std::env::var(name).ok()?.parse().ok()
}

fn reconcile_options() -> &'static ReconcileOptions {
    static OPTIONS: OnceLock<ReconcileOptions> = OnceLock::new();
    OPTIONS.get_or_init(|| {
        let defaults = ReconcileOptions::default();
        ReconcileOptions {
            match_threshold: env_f64("MODULAR_PATCH_REMAP_THRESHOLD")
                .unwrap_or(defaults.match_threshold),
            ambiguity_margin: env_f64("MODULAR_PATCH_REMAP_MARGIN")
                .unwrap_or(defaults.ambiguity_margin),
            debug_log: matches!(
                std::env::var("MODULAR_DEBUG_LOG").as_deref(),
                Ok("1" | "true")
            ),
        }
    })
}

/// Prepares `graph` to replace `baseline`, the patch playing.
///
/// `source_id` names the buffer (song) the graph came from. Modules and taps
/// carry over only from a patch of the same source; a graph from another
/// source is a full change, and one replacing a different source's patch
/// restarts the transport. Without a source id nothing carries over and the
/// transport keeps running.
pub(crate) fn plan(
    mut graph: PatchGraph,
    source_id: Option<&str>,
    baseline: Option<&Submission>,
) -> Plan {
    let options = reconcile_options();
    let baseline_source = baseline.and_then(|b| b.source_id.as_deref());
    let source_id = source_id.filter(|s| !s.is_empty());
    let reconciles = source_id.is_some() && baseline_source == source_id;
    let reset_clock = source_id.is_some() && baseline_source.is_some() && !reconciles;
    let playing = baseline.filter(|_| reconciles);

    let pairs = reconcile(&graph, playing.map(|b| &b.graph), options);
    if options.debug_log {
        eprintln!(
            "[patch-remap] summary reconcile={reconciles} source={} remaps={} threshold={:.4} margin={:.4}",
            source_id.unwrap_or("none"),
            pairs.len(),
            options.match_threshold,
            options.ambiguity_margin
        );
    }
    graph.module_id_remaps = Some(
        pairs
            .iter()
            .map(|(from, to)| ModuleIdRemap {
                from: from.clone(),
                to: to.clone(),
            })
            .collect(),
    );
    let module_id_remap: HashMap<String, String> = pairs.into_iter().collect();
    let taps = tap_slots::place_taps(&mut graph, playing.map(|b| &b.graph), &module_id_remap);

    Plan {
        graph,
        reset_clock,
        module_id_remap,
        taps,
        replaces_update_id: playing.map(|b| b.update_id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn graph() -> PatchGraph {
        PatchGraph {
            modules: vec![],
            module_id_remaps: None,
            scopes: vec![],
            vu_meters: vec![],
        }
    }

    fn submission(source_id: Option<&str>, update_id: u64) -> Submission {
        Submission {
            graph: graph(),
            source_id: source_id.map(str::to_string),
            update_id,
        }
    }

    fn baseline_id(patches: &SubmittedPatches, applied: u64) -> Option<u64> {
        patches.baseline(applied).map(|s| s.update_id)
    }

    #[test]
    fn nothing_submitted_means_no_baseline() {
        assert_eq!(baseline_id(&SubmittedPatches::default(), 0), None);
    }

    #[test]
    fn the_latest_applied_update_is_the_baseline() {
        let mut patches = SubmittedPatches::default();
        patches.record(submission(Some("a"), 1));
        patches.record(submission(Some("a"), 2));
        patches.record(submission(Some("a"), 3));
        assert_eq!(baseline_id(&patches, 3), Some(3));
        // Update 2 applied after update 3's baseline was read.
        assert_eq!(baseline_id(&patches, 2), Some(2));
        // Updates 2 and 3 are still queued.
        assert_eq!(baseline_id(&patches, 1), Some(1));
    }

    #[test]
    fn a_cancelled_update_is_forgotten() {
        let mut patches = SubmittedPatches::default();
        patches.record(submission(Some("a"), 1));
        patches.record(submission(Some("b"), 2));
        patches.resolve(2);
        assert_eq!(baseline_id(&patches, 2), Some(1));
        patches.resolve(1);
        assert_eq!(baseline_id(&patches, 2), None);
    }

    #[test]
    fn a_cancelled_id_the_meter_keeps_reporting_changes_nothing_later() {
        let mut patches = SubmittedPatches::default();
        patches.record(submission(Some("a"), 1));
        patches.record(submission(Some("b"), 2));
        patches.resolve(2);
        patches.record(submission(Some("a"), 3));
        patches.resolve(2);
        assert_eq!(baseline_id(&patches, 3), Some(3));
    }

    #[test]
    fn clearing_forgets_every_submission() {
        let mut patches = SubmittedPatches::default();
        patches.record(submission(Some("a"), 1));
        patches.clear();
        assert_eq!(baseline_id(&patches, 1), None);
    }

    #[test]
    fn only_a_patch_of_the_same_source_carries_over() {
        let playing = submission(Some("a"), 4);
        let same = plan(graph(), Some("a"), Some(&playing));
        assert_eq!(same.replaces_update_id, Some(4));
        assert!(!same.reset_clock);

        let other = plan(graph(), Some("b"), Some(&playing));
        assert_eq!(other.replaces_update_id, None);
        assert!(other.reset_clock, "switching songs restarts the transport");
    }

    #[test]
    fn the_first_patch_and_a_sourceless_one_keep_the_transport_running() {
        let first = plan(graph(), Some("a"), None);
        assert!(!first.reset_clock);
        assert_eq!(first.replaces_update_id, None);

        let playing = submission(Some("a"), 1);
        for source in [None, Some("")] {
            let sourceless = plan(graph(), source, Some(&playing));
            assert!(!sourceless.reset_clock);
            assert_eq!(sourceless.replaces_update_id, None);
        }
    }
}
