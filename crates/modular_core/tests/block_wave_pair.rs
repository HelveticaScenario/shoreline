//! `$wavemorph` and `$waveblend` render identically on the block and
//! per-sample paths: held and modulated pitch, crossfade and position, across
//! two tables of different frame sizes and counts, and stay allocation-free.

mod block_common;

use block_common::*;
use serde_json::{Value, json};

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

const MODULES: [&str; 2] = ["$wavemorph", "$waveblend"];

fn wav(path: &str) -> Value {
    json!({ "type": "wav_ref", "path": path, "channels": 1 })
}

#[test]
fn wave_pair_paths_agree() {
    for module in MODULES {
        let (a, b) = (wav("table"), wav("table2"));
        check_paths_agree(
            module,
            json!({ "wavA": a, "wavB": b, "pitch": [0.0, 0.7, -1.3, 2.1], "crossfade": 2.0 }),
        );
        check_paths_agree(
            module,
            json!({
                "wavA": a,
                "wavB": b,
                "pitch": poly_cable("lfo", LANES),
                "crossfade": poly_cable("src", LANES),
                "position": cable("lfo", 1),
            }),
        );
        // Crossfades past either end read one table alone.
        for crossfade in [0.0, 5.0, -2.0, 7.0] {
            check_paths_agree(
                module,
                json!({ "wavA": a, "wavB": b, "pitch": 0.5, "crossfade": crossfade, "position": 3.0 }),
            );
        }
        // A file that is not loaded reads as silence.
        check_paths_agree(
            module,
            json!({ "wavA": wav("missing"), "wavB": b, "pitch": 0.5, "crossfade": cable("src", 0) }),
        );
    }
}

#[test]
fn allocation_free() {
    for module in MODULES {
        assert_eq!(
            allocations_while_rendering(
                module,
                json!({
                    "wavA": wav("table"),
                    "wavB": wav("table2"),
                    "pitch": poly_cable("lfo", LANES),
                    "crossfade": cable("src", 0),
                    "position": cable("lfo", 1),
                })
            ),
            0,
            "{module}"
        );
    }
}
