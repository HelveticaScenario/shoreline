//! `$sine` renders identically on the block and per-sample paths: held and
//! modulated pitch, FM, phase offset, hard sync and restart.

mod block_common;

use block_common::*;
use serde_json::json;

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

#[test]
fn sine_paths_agree() {
    check_paths_agree("$sine", json!({ "freq": [0.0, 0.5, -1.0, 2.0] }));
    check_paths_agree(
        "$sine",
        json!({
            "freq": poly_cable("lfo", LANES),
            "fm": cable("src", 1),
            "fmMode": "exp",
            "phaseOffset": 0.25,
        }),
    );
    check_paths_agree(
        "$sine",
        json!({ "freq": 1.0, "restart": poly_cable("src", LANES), "phaseOffset": cable("lfo", 0) }),
    );
    check_paths_agree("$sine", json!({ "freq": [0.0, 1.5], "sync": 1.3 }));
    check_paths_agree(
        "$sine",
        json!({ "freq": poly_cable("lfo", LANES), "sync": cable("lfo", 1), "restart": cable("src", 0), "phaseOffset": 0.25 }),
    );
}

#[test]
fn outputs_render_the_same_whichever_others_are_read() {
    check_connections_agree(
        "$sine",
        json!({ "freq": poly_cable("lfo", LANES), "restart": cable("src", 0), "sync": 0.7 }),
        &["sin", "cos"],
        0.0,
        1,
    );
}

#[test]
fn allocation_free() {
    assert_eq!(
        allocations_while_rendering(
            "$sine",
            json!({ "freq": poly_cable("src", LANES), "fm": cable("src", 0), "restart": cable("src", 1), "sync": cable("lfo", 1) })
        ),
        0
    );
}
