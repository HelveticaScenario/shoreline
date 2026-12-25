use modular_mod_core::phase_warp::PhaseWarp;
use modular_runtime::poly::PolySignal;
use modular_runtime::types::{CableSource, Connect, Signal};
use std::cell::Cell;

fn source(module: &str, port: &str) -> CableSource {
    CableSource {
        module: module.to_string(),
        port: port.to_string(),
    }
}

#[test]
fn collect_cables_phase_warp_with_signal_cable() {
    let warp = PhaseWarp::Bend {
        amount: PolySignal::mono(Signal::cable("LFO", "out", 0)),
    };
    let mut sink = Vec::new();
    warp.collect_cables(&mut sink);
    assert_eq!(sink, vec![source("LFO", "out")]);
}

#[test]
fn collect_cables_phase_warp_pipe_recurses() {
    // Pipe(Bend{amount: cable→A}, Sync{ratio: cable→B})
    let warp = PhaseWarp::Pipe {
        first: Box::new(PhaseWarp::Bend {
            amount: PolySignal::mono(Signal::cable("A", "out", 0)),
        }),
        second: Box::new(PhaseWarp::Sync {
            ratio: PolySignal::mono(Signal::cable("B", "out", 0)),
        }),
    };
    let mut sink = Vec::new();
    warp.collect_cables(&mut sink);
    assert_eq!(sink, vec![source("A", "out"), source("B", "out")]);
}

#[test]
fn collect_cables_phase_warp_identity_emits_nothing() {
    let mut sink = Vec::new();
    PhaseWarp::Identity.collect_cables(&mut sink);
    assert!(sink.is_empty());
}

#[test]
fn inject_index_ptr_through_phase_warp_pipe_reaches_nested_cables() {
    let cell = Cell::new(99usize);
    let ptr: *const Cell<usize> = &cell;

    let mut warp = PhaseWarp::Pipe {
        first: Box::new(PhaseWarp::Bend {
            amount: PolySignal::mono(Signal::cable("A", "out", 0)),
        }),
        second: Box::new(PhaseWarp::Sync {
            ratio: PolySignal::mono(Signal::cable("B", "out", 0)),
        }),
    };
    warp.inject_index_ptr(ptr);

    // Reach into nested cables and verify both got the pointer.
    if let PhaseWarp::Pipe { first, second } = &warp {
        for inner in [first.as_ref(), second.as_ref()] {
            let cable = match inner {
                PhaseWarp::Bend { amount } => amount.get(0),
                PhaseWarp::Sync { ratio } => ratio.get(0),
                _ => panic!("unexpected inner variant"),
            };
            if let Some(Signal::Cable { index_ptr, .. }) = cable {
                assert!(!index_ptr.is_null());
                assert_eq!(unsafe { (*(*index_ptr)).get() }, 99);
            } else {
                panic!("expected Cable inside the warp");
            }
        }
    }
}
