//! The order and alignment each frame's strokes take in its own table, and how
//! a morph pairs one frame's strokes with the next frame's.

use super::align::open_direction;
use super::stroke::{Alignment, FittedStroke};
use super::transition::{RawMatch, RawTransition, nearest_point_in_frame};

/// One of a frame's own strokes, as that frame's table runs it.
#[derive(Clone, Copy)]
pub(super) struct OrientedStroke {
    pub(super) idx: usize,
    pub(super) align: Alignment,
}

/// Every frame's own strokes in the order and alignment its table draws them.
/// Frame 0 keeps document order; each later frame follows the frame before
/// it, its matched strokes in their partners' order and alignment, then the
/// rest in document order.
pub(super) fn canonical_orders(
    raw_frames: &[Vec<FittedStroke>],
    transitions: &[RawTransition],
) -> Vec<Vec<OrientedStroke>> {
    let mut orders: Vec<Vec<OrientedStroke>> = Vec::with_capacity(raw_frames.len());
    orders.push(
        (0..raw_frames[0].len())
            .map(|idx| OrientedStroke {
                idx,
                align: Alignment::IDENTITY,
            })
            .collect(),
    );
    for k in 1..raw_frames.len() {
        let (from_raw, to_raw, tr) = (&raw_frames[k - 1], &raw_frames[k], &transitions[k - 1]);
        let mut next = Vec::with_capacity(to_raw.len());
        for a in &orders[k - 1] {
            if let RawMatch::Matched { to_idx, align } = tr.from_match[a.idx] {
                let (sa, sb) = (&from_raw[a.idx], &to_raw[to_idx]);
                let align = if sa.closed && !sb.closed {
                    open_direction(sa, a.align, sb)
                } else {
                    align.compose(a.align, sb.closed)
                };
                next.push(OrientedStroke { idx: to_idx, align });
            }
        }
        next.extend(tr.unmatched_to.iter().map(|&(idx, _)| OrientedStroke {
            idx,
            align: Alignment::IDENTITY,
        }));
        orders.push(next);
    }
    orders
}

/// What one side of a morph segment draws.
#[derive(Clone, Copy)]
pub(super) enum Side {
    /// The stroke at this position of the frame's own order.
    Own(usize),
    /// The shape outside the frames with this index.
    Shared(usize),
    /// A dot that a stroke of the other frame grows from or shrinks into.
    Anchor([f32; 2]),
}

/// One stroke of a morph, drawn as `from` at the start and `to` at the end.
#[derive(Clone, Copy)]
pub(super) struct Segment {
    pub(super) from: Side,
    pub(super) to: Side,
}

/// The segments of the morph from frame `from` to frame `to`, in an order that
/// runs both frames' strokes in their own tables' order, then the shapes
/// outside the frames. A matched pair whose order disagrees with the others
/// (only possible on the morph back to frame 0) shrinks into one anchor and
/// grows from another instead.
pub(super) fn pair_segments(
    from: (&[OrientedStroke], &[FittedStroke]),
    to: (&[OrientedStroke], &[FittedStroke]),
    tr: &RawTransition,
    shared_count: usize,
) -> Vec<Segment> {
    let (from_order, from_raw) = from;
    let (to_order, to_raw) = to;
    let mut to_pos = vec![0usize; to_raw.len()];
    for (pos, s) in to_order.iter().enumerate() {
        to_pos[s.idx] = pos;
    }
    let matches: Vec<(usize, usize)> = from_order
        .iter()
        .enumerate()
        .filter_map(|(pa, a)| match tr.from_match[a.idx] {
            RawMatch::Matched { to_idx, .. } => Some((pa, to_pos[to_idx])),
            RawMatch::Unmatched(_) => None,
        })
        .collect();
    let mut partner = vec![None; from_order.len()];
    for (&(pa, pb), keep) in matches.iter().zip(longest_increasing(&matches)) {
        if keep {
            partner[pa] = Some(pb);
        }
    }
    let mut born_anchor = vec![None; to_raw.len()];
    for &(j, anchor) in &tr.unmatched_to {
        born_anchor[j] = Some(anchor);
    }
    let born = |pb: usize| {
        let b = to_order[pb].idx;
        let anchor =
            born_anchor[b].unwrap_or_else(|| nearest_point_in_frame(from_raw, to_raw[b].centroid));
        Segment {
            from: Side::Anchor(anchor),
            to: Side::Own(pb),
        }
    };

    let mut segments = Vec::with_capacity(from_order.len() + to_order.len() + shared_count);
    let mut next_b = 0;
    for (pa, a) in from_order.iter().enumerate() {
        if let Some(pb) = partner[pa] {
            segments.extend((next_b..pb).map(born));
            segments.push(Segment {
                from: Side::Own(pa),
                to: Side::Own(pb),
            });
            next_b = pb + 1;
        } else {
            let anchor = match tr.from_match[a.idx] {
                RawMatch::Unmatched(anchor) => anchor,
                RawMatch::Matched { .. } => {
                    nearest_point_in_frame(to_raw, from_raw[a.idx].centroid)
                }
            };
            segments.push(Segment {
                from: Side::Own(pa),
                to: Side::Anchor(anchor),
            });
        }
    }
    segments.extend((next_b..to_order.len()).map(born));
    segments.extend((0..shared_count).map(|i| Segment {
        from: Side::Shared(i),
        to: Side::Shared(i),
    }));
    segments
}

/// Marks a longest run of `matches` (pairs of positions, increasing in the
/// first) whose second positions also increase.
fn longest_increasing(matches: &[(usize, usize)]) -> Vec<bool> {
    // `tails[len]` is the match ending the run of `len + 1` with the smallest end.
    let mut tails: Vec<usize> = Vec::new();
    let mut prev = vec![None; matches.len()];
    for (i, &(_, pb)) in matches.iter().enumerate() {
        let len = tails.partition_point(|&t| matches[t].1 < pb);
        if len > 0 {
            prev[i] = Some(tails[len - 1]);
        }
        if len == tails.len() {
            tails.push(i);
        } else {
            tails[len] = i;
        }
    }
    let mut keep = vec![false; matches.len()];
    let mut cur = tails.last().copied();
    while let Some(i) = cur {
        keep[i] = true;
        cur = prev[i];
    }
    keep
}

#[cfg(test)]
mod tests {
    use super::longest_increasing;

    #[test]
    fn longest_increasing_keeps_matches_in_agreeing_order() {
        let matches = [(0, 2), (1, 0), (2, 1), (3, 3)];
        assert_eq!(longest_increasing(&matches), [false, true, true, true]);
        assert!(longest_increasing(&[]).is_empty());
    }
}
