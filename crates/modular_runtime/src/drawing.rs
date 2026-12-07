//! `Drawing` — a line drawing read from an SVG file, flattened into a table a
//! phase can trace.

mod fit;
mod flatten;
mod morph;
mod param;
mod parse;
mod table;
#[cfg(test)]
mod test_support;

pub use flatten::flatten_cubic;
pub use param::Drawing;
pub use table::DrawingTable;

/// Points in a traced drawing, spaced evenly along its length.
pub const DRAWING_TABLE_LEN: usize = 8192;

/// Half the side of the square a drawing is fitted into, in volts.
pub const DRAWING_HALF_SPAN: f32 = 5.0;

/// Endpoint tolerance (in volts) for treating a stroke as closed or two
/// adjacent strokes as continuous without lifting the pen.
const CLOSED_EPS: f32 = 1e-4;

type Stroke = Vec<[f32; 2]>;

#[inline]
fn distance(a: &[f32; 2], b: &[f32; 2]) -> f32 {
    distance_f64(a, b) as f32
}

#[inline]
fn distance_f64(a: &[f32; 2], b: &[f32; 2]) -> f64 {
    let dx = f64::from(b[0]) - f64::from(a[0]);
    let dy = f64::from(b[1]) - f64::from(a[1]);
    (dx * dx + dy * dy).sqrt()
}

/// The point `t` of the way from `a` to `b`.
#[inline]
fn lerp(a: [f32; 2], b: [f32; 2], t: f32) -> [f32; 2] {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/// Runs `f` over `items`, splitting across worker threads when `items` is large
/// enough to amortize thread spawning. Each worker thread initializes its own
/// reusable scratch state once via `init`.
fn parallel_map_with<T, S, R, I, F>(items: &[T], min_per_thread: usize, init: I, f: F) -> Vec<R>
where
    T: Sync,
    R: Send,
    I: Fn() -> S + Sync,
    F: Fn(&mut S, &T) -> R + Sync,
{
    let n = items.len();
    let max_threads = std::thread::available_parallelism().map_or(1, |p| p.get());
    let threads = max_threads.min(n / min_per_thread.max(1));
    if threads <= 1 {
        let mut state = init();
        return items.iter().map(|item| f(&mut state, item)).collect();
    }
    let chunk_size = n.div_ceil(threads);
    let mut out = Vec::with_capacity(n);
    std::thread::scope(|s| {
        let handles: Vec<_> = items
            .chunks(chunk_size)
            .map(|chunk| {
                let init = &init;
                let f = &f;
                s.spawn(move || {
                    let mut state = init();
                    chunk
                        .iter()
                        .map(|item| f(&mut state, item))
                        .collect::<Vec<R>>()
                })
            })
            .collect();
        for handle in handles {
            out.extend(handle.join().expect("drawing worker thread panicked"));
        }
    });
    out
}

/// Runs `f` over `items`, splitting across worker threads when `items` is large
/// enough to amortize thread spawning.
fn parallel_map<T, R, F>(items: &[T], min_per_thread: usize, f: F) -> Vec<R>
where
    T: Sync,
    R: Send,
    F: Fn(&T) -> R + Sync,
{
    parallel_map_with(items, min_per_thread, || (), |_, item| f(item))
}
