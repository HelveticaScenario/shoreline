//! `$buffer` and `$delayRead` read back what was written, in and out of
//! feedback cycles, whatever the block size.

use std::collections::HashMap;

use serde_json::json;

mod common;
use common::*;

// ─── Buffer + DelayRead pipeline ─────────────────────────────────────────────

#[test]
fn buffer_and_delay_read_pipeline() {
    // Feed a constant signal into $buffer, then read it back via $delayRead.
    // After the buffer fills past the delay time, every position holds the same
    // constant value, so the delayed read should converge to that value.
    //
    // Signal chain: $amp(input=2, factor=5) → $buffer → $delayRead
    // factor=5.0 means 1× gain, so output = 2.0
    let graph = make_graph(vec![
        ("sig", "$amp", json!({ "input": 2.0, "factor": 5.0 })),
        (
            "buf",
            "$buffer",
            json!({
                "input": { "type": "cable", "module": "sig", "port": "output", "lane": 0 },
                "length": 0.1
            }),
        ),
        (
            "delay",
            "$delayRead",
            json!({
                "buffer": { "type": "buffer_ref", "module": "buf", "port": "buffer", "lanes": 1 },
                "time": 0.001
            }),
        ),
    ]);
    let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // 0.001s delay at 48 kHz = 48 frames.
    // Process 500 frames so param smoothing converges and the buffer is well-filled.
    for _ in 0..500 {
        process_frame(&patch);
    }

    let delay_module = patch.sampleables.get("delay").unwrap();
    let sample = delay_module.get_value_at(DEFAULT_PORT, 0, 0);

    assert!(
        (sample - 2.0).abs() < 0.1,
        "delay read should output ~2.0 (constant input after filling), got {sample}"
    );
}

#[test]
fn delay_reads_do_not_depend_on_block_size() {
    // A fractional, modulated delay reads between buffer frames, so it rounds
    // alike only if every block size puts each sample at the same absolute
    // write position.
    let cable = |module: &str| {
        let port = if module == "lfo" {
            SINE_PORT
        } else {
            DEFAULT_PORT
        };
        json!({ "type": "cable", "module": module, "port": port, "lane": 0 })
    };
    let graph = make_graph(vec![
        ("src", "$saw", json!({ "freq": 0.0 })),
        ("lfo", "$sine", json!({ "freq": -4.0 })),
        (
            "depth",
            "$amp",
            json!({ "input": cable("lfo"), "factor": 0.002 }),
        ),
        (
            "time",
            "$add",
            json!({ "input": cable("depth"), "offset": 0.0123456 }),
        ),
        (
            "buf",
            "$buffer",
            json!({ "input": cable("src"), "length": 0.05 }),
        ),
        (
            "delay",
            "$delayRead",
            json!({
                "buffer": { "type": "buffer_ref", "module": "buf", "port": "buffer", "lanes": 1 },
                "time": cable("time"),
            }),
        ),
    ]);
    let render = |block_size: usize| {
        let patch = from_graph(&graph, SAMPLE_RATE, block_size, &HashMap::new())
            .expect("from_graph failed");
        let mut out = Vec::new();
        for _ in 0..(8192 / block_size) {
            for module in patch.sampleables.values() {
                module.start_block();
            }
            for id in ["src", "lfo", "time", "buf", "delay"] {
                patch.sampleables[id].ensure_processed_to(block_size);
            }
            let delay = &patch.sampleables["delay"];
            out.extend((0..block_size).map(|i| delay.get_value_at(DEFAULT_PORT, 0, i).to_bits()));
        }
        out
    };
    let reference = render(64);
    assert!(reference.iter().any(|&bits| f32::from_bits(bits) != 0.0));
    for block_size in [1, 128, 256, 1024] {
        assert!(
            render(block_size) == reference,
            "block size {block_size} renders a different delay"
        );
    }
}

#[test]
fn buffer_inserted_mid_block_keeps_writing_forward() {
    // A patch swap can add a `$buffer` partway through a block: it renders
    // that block's remaining slots without a block start, and the next block
    // continues after them.
    let graph = make_graph(vec![(
        "buf",
        "$buffer",
        json!({ "input": 1.0, "length": 0.05 }),
    )]);
    let patch = from_graph(&graph, SAMPLE_RATE, 8, &HashMap::new()).expect("from_graph failed");
    let buf = &patch.sampleables["buf"];
    let cursor = || buf.get_buffer_output("buffer").unwrap().read_write_index();
    buf.set_initial_index(5);
    buf.ensure_processed_to(8);
    assert_eq!(cursor(), 0);
    buf.start_block();
    assert_eq!(cursor(), 8);
}

#[test]
fn buffer_feedback_cycle_propagates_through_delay_read() {
    // Verify that a cable cycle routed through a Buffer (delayRead's output
    // fed back into the buffer's input via mix) actually moves data around
    // the loop. If the cycle drops samples, delayRead never sees its own
    // output and the loop output stays pinned at the input value.
    //
    //   src ────┐
    //           ▼
    //          mix ──► buf ──► delayRead ──► feedback ──┐
    //           ▲                                       │
    //           └───────────────────────────────────────┘
    let graph = make_graph(vec![
        ("src", "$amp", json!({ "input": 1.0, "factor": 5.0 })),
        (
            "feedback",
            "$amp",
            json!({
                "input": { "type": "cable", "module": "delayRead", "port": "output", "lane": 0 },
                "factor": 4.0,
            }),
        ),
        (
            "mix",
            "$mix",
            json!({
                "inputs": [
                    { "type": "cable", "module": "src", "port": "output", "lane": 0 },
                    { "type": "cable", "module": "feedback", "port": "output", "lane": 0 },
                ],
            }),
        ),
        (
            "buf",
            "$buffer",
            json!({
                "input": { "type": "cable", "module": "mix", "port": "output", "lane": 0 },
                "length": 0.05,
            }),
        ),
        (
            "delayRead",
            "$delayRead",
            json!({
                "buffer": { "type": "buffer_ref", "module": "buf", "port": "buffer", "lanes": 1 },
                "time": 0.01,
            }),
        ),
    ]);
    let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    for _ in 0..20_000 {
        process_frame(&patch);
    }

    let dr_value = patch
        .sampleables
        .get("delayRead")
        .unwrap()
        .get_value_at(DEFAULT_PORT, 0, 0);

    // Steady state of 1 / (1 - 0.8) = 5. A dropped cycle pins delayRead at
    // the 1 V input.
    assert!(
        (dr_value - 5.0).abs() < 0.1,
        "feedback cycle did not converge to steady state; got dr={dr_value}"
    );
}

#[test]
fn delay_read_output_lags_behind_buffer_passthrough() {
    // Use a ramp signal (via $saw at a moderate frequency) as input to $buffer.
    // Compare the $buffer passthrough output to the $delayRead output.
    // Because $delayRead reads with a time offset, the two should differ on a
    // frame-by-frame basis when the input is changing.
    let graph = make_graph(vec![
        ("osc", "$saw", json!({ "freq": 0.0 })), // C4 ≈ 261 Hz — changes quickly
        (
            "buf",
            "$buffer",
            json!({
                "input": { "type": "cable", "module": "osc", "port": "output", "lane": 0 },
                "length": 0.1
            }),
        ),
        (
            "delay",
            "$delayRead",
            json!({
                "buffer": { "type": "buffer_ref", "module": "buf", "port": "buffer", "lanes": 1 },
                "time": 0.005
            }),
        ),
    ]);
    let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // Let oscillator and buffer settle for 500 frames
    for _ in 0..500 {
        process_frame(&patch);
    }

    let buf_module = patch.sampleables.get("buf").unwrap();
    let delay_module = patch.sampleables.get("delay").unwrap();

    // Collect samples from both and count how many differ
    let mut differences = 0;
    let sample_count = 500;
    for _ in 0..sample_count {
        process_frame(&patch);
        let buf_sample = buf_module.get_value_at(DEFAULT_PORT, 0, 0);
        let delay_sample = delay_module.get_value_at(DEFAULT_PORT, 0, 0);
        if (buf_sample - delay_sample).abs() > 0.01 {
            differences += 1;
        }
    }

    // With a fast-changing signal and 0.005s delay (240 frames at 48kHz),
    // the delayed output should differ from the passthrough on most frames.
    assert!(
        differences > sample_count / 2,
        "delay read should lag behind buffer passthrough — only {differences}/{sample_count} samples differed"
    );
}
