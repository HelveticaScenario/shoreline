//! The audio thread never blocks on the scope locks at a patch swap: a scope
//! membership that loses the `try_lock` race waits, and installs in order.

use super::tests::{create_test_processor_with_block_size, scope_key, test_scope};
use super::*;

const SR: f32 = 44_100.0;
const BLOCK: usize = 64;

/// An update playing one `$sine` at `osc`, scoped once, with a stash sized
/// for its scope as the main thread builds it.
fn sine_update() -> PatchUpdate {
    let deserializers = modular_core::dsp::get_params_deserializers();
    let cached = deserializers["$sine"](serde_json::json!({ "freq": 0.0 })).unwrap();
    let mut update = PatchUpdate::default();
    modular_core::insert_modules(
        &mut update.new_patch,
        [(
            "osc".to_string(),
            "$sine".to_string(),
            modular_core::params::DeserializedParams {
                params: cached.params,
                lane_count: cached.lane_count,
                f64_inputs: false,
                channels: 1,
            },
            modular_core::types::ProcessingMode::Block,
        )],
        SR,
        BLOCK,
    )
    .unwrap();
    update.process_order_ids = vec!["osc".into()];
    let key = scope_key("osc");
    update
        .scope_next
        .insert(key.clone(), test_scope(100, None, SR));
    update.scope_stash_next = ScopeStash::new(vec![key], BLOCK);
    update
}

fn run_block(processor: &mut AudioProcessor) {
    for module in processor.patch.sampleables.values() {
        module.start_block();
    }
    processor.process_all_modules_to(BLOCK);
    processor.drain_taps(0..BLOCK);
}

#[test]
fn a_contended_swap_plays_its_patch_and_installs_its_scopes_later() {
    let (_cmd, mut processor) = create_test_processor_with_block_size(BLOCK);
    processor.apply_patch_update(Box::new(sine_update()), 0);
    run_block(&mut processor);

    let mut next = sine_update();
    let added = scope_key("added");
    next.scope_next
        .insert(added.clone(), test_scope(100, None, SR));
    let held = Arc::clone(&processor.scope_collection);
    let guard = held.lock();
    processor.apply_patch_update(Box::new(next), 0);
    assert!(processor.pending_scope_swap.is_some());
    assert!(!guard.contains_key(&added), "membership waits for the lock");
    // Blocks rendered meanwhile stash against the pending membership.
    run_block(&mut processor);
    drop(guard);

    run_block(&mut processor);
    assert!(processor.pending_scope_swap.is_none());
    let scopes = processor.scope_collection.lock();
    assert!(scopes.contains_key(&added));
    let osc = &scopes[&scope_key("osc")];
    assert_eq!(osc.total_written, 3 * BLOCK as u64, "no block lost");
    assert_eq!(osc.continuous_start, 0, "no gap in the history");
}

#[test]
fn a_groups_lock_held_elsewhere_defers_the_swap_too() {
    let (_cmd, mut processor) = create_test_processor_with_block_size(BLOCK);
    let held = Arc::clone(&processor.scope_groups);
    let guard = held.lock();
    processor.apply_patch_update(Box::new(sine_update()), 0);
    assert!(processor.pending_scope_swap.is_some());
    drop(guard);
    assert!(processor.try_install_pending_scope_swap());
    assert!(
        processor
            .scope_collection
            .lock()
            .contains_key(&scope_key("osc"))
    );
}

#[test]
fn a_superseding_update_installs_only_its_own_membership_fresh() {
    let (_cmd, mut processor) = create_test_processor_with_block_size(BLOCK);
    processor.apply_patch_update(Box::new(sine_update()), 0);
    run_block(&mut processor);

    let first_only = scope_key("first");
    let mut first = sine_update();
    first
        .scope_next
        .insert(first_only.clone(), test_scope(100, None, SR));
    let second = sine_update();
    let held = Arc::clone(&processor.scope_collection);
    let guard = held.lock();
    processor.apply_patch_update(Box::new(first), 0);
    processor.apply_patch_update(Box::new(second), 0);
    drop(guard);

    assert!(processor.try_install_pending_scope_swap());
    let scopes = processor.scope_collection.lock();
    assert!(!scopes.contains_key(&first_only));
    assert_eq!(scopes[&scope_key("osc")].total_written, 0);
}
