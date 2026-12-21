//! The audio thread never blocks on the meter lock at a patch swap: meters
//! that lose the `try_lock` race wait, level the playing patch meanwhile, and
//! install in order.

use super::tests::create_test_processor_with_block_size;
use super::*;

const SR: f32 = 44_100.0;

fn update_metering(module_id: &str) -> Box<PatchUpdate> {
    let spec = modular_core::types::VuMeterSpec {
        key: "meter".into(),
        module_id: module_id.into(),
        port_name: "output".into(),
        channels: 1,
        mute_module_id: None,
        control_sources: None,
    };
    Box::new(PatchUpdate {
        vu_next: vec![VuMeterState::new(&spec, SR)],
        ..PatchUpdate::default()
    })
}

fn metered(meters: &[VuMeterState]) -> Vec<&str> {
    meters.iter().map(|m| m.module_id.as_str()).collect()
}

#[test]
fn an_uncontended_swap_installs_its_meters_at_once() {
    let (_cmd, mut processor) = create_test_processor_with_block_size(1);
    processor.apply_patch_update(update_metering("a"), 0);
    assert!(processor.pending_meters.is_none());
    assert_eq!(metered(&processor.vu_collection.lock()), ["a"]);
}

#[test]
fn a_contended_swap_installs_its_meters_once_the_lock_is_free() {
    let (_cmd, mut processor) = create_test_processor_with_block_size(1);
    processor.apply_patch_update(update_metering("a"), 0);

    let held = Arc::clone(&processor.vu_collection);
    let guard = held.lock();
    processor.apply_patch_update(update_metering("b"), 0);
    processor.drain_taps(0..1);
    assert_eq!(metered(&guard), ["a"], "the meters wait for the lock");
    drop(guard);

    processor.drain_taps(0..1);
    assert!(processor.pending_meters.is_none());
    assert_eq!(metered(&processor.vu_collection.lock()), ["b"]);
}

#[test]
fn only_the_last_of_two_contended_swaps_installs_its_meters() {
    let (_cmd, mut processor) = create_test_processor_with_block_size(1);
    let held = Arc::clone(&processor.vu_collection);
    let guard = held.lock();
    processor.apply_patch_update(update_metering("a"), 0);
    processor.apply_patch_update(update_metering("b"), 0);
    drop(guard);
    processor.try_install_pending_meters();
    assert_eq!(metered(&processor.vu_collection.lock()), ["b"]);
}

#[test]
fn waiting_meters_level_the_playing_patch() {
    let (_cmd, mut processor) = create_test_processor_with_block_size(1);
    let deserializers = modular_core::dsp::get_params_deserializers();
    let cached = deserializers["$signal"](serde_json::json!({ "value": 3.0 })).unwrap();
    let mut update = update_metering("dc");
    modular_core::insert_modules(
        &mut update.new_patch,
        [(
            "dc".to_string(),
            "$signal".to_string(),
            modular_core::params::DeserializedParams {
                params: cached.params,
                lane_count: cached.lane_count,
                f64_inputs: false,
                channels: 1,
            },
            modular_core::types::ProcessingMode::Block,
        )],
        SR,
        1,
    )
    .unwrap();
    update.process_order_ids = vec!["dc".into()];

    let held = Arc::clone(&processor.vu_collection);
    let guard = held.lock();
    processor.apply_patch_update(update, 0);
    for module in processor.patch.sampleables.values() {
        module.start_block();
    }
    processor.process_all_modules_to(1);
    processor.drain_taps(0..1);
    drop(guard);

    processor.try_install_pending_meters();
    let frame = processor.vu_collection.lock()[0].take_frame();
    assert_eq!(frame.peak, [3.0]);
}
