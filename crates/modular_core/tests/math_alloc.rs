//! `$math` renders without touching the heap.

mod block_common;

use block_common::*;
use serde_json::json;

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

#[test]
fn allocation_free() {
    for expression in [
        "x * sin(t) + min(y, 2)",
        "hzToV(vToHz(x) + 100)",
        // Expressions without a value output 0.
        "x + nope",
        "nope(x, y)",
        "vToHz()",
        r#"print("x", x)"#,
        r#"print("%d", x)"#,
    ] {
        assert_eq!(
            allocations_while_rendering(
                "$math",
                json!({
                    "expression": expression,
                    "x": poly_cable("src", LANES),
                    "y": poly_cable("lfo", 2),
                })
            ),
            0,
            "{expression}"
        );
    }
}
