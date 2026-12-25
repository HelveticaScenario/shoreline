//! Turning a traced vector document into strokes a pen can draw in one pass:
//! filtered, ordered so the jumps between them stay short, and written back
//! out as SVG path data with their curves intact.

use std::fmt::Write;

use modular_core::drawing::flatten_cubic;
use vtracer::VectorDoc;
use vtracer::ir::PathCmd;

/// Vertices of a closed stroke tried as the place the pen enters it.
const ENTRY_CANDIDATES: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Segment {
    Line([f32; 2]),
    /// Two control points, then the end.
    Cubic([f32; 2], [f32; 2], [f32; 2]),
}

impl Segment {
    fn end(&self) -> [f32; 2] {
        match *self {
            Segment::Line(p) | Segment::Cubic(_, _, p) => p,
        }
    }
}

/// One continuous line, in picture pixels.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Stroke {
    pub(super) start: [f32; 2],
    pub(super) segments: Vec<Segment>,
}

impl Stroke {
    fn end(&self) -> [f32; 2] {
        self.segments.last().map_or(self.start, Segment::end)
    }

    fn is_closed(&self) -> bool {
        self.segments.len() > 1 && distance(self.start, self.end()) <= 1e-3
    }

    /// The start for `i` = 0, otherwise the end of segment `i - 1`.
    fn vertex(&self, i: usize) -> [f32; 2] {
        if i == 0 {
            self.start
        } else {
            self.segments[i - 1].end()
        }
    }

    /// Where the pen leaves this stroke if entered via `entry`.
    fn exit_for(&self, entry: Entry) -> [f32; 2] {
        match entry {
            Entry::Start | Entry::At(0) => self.end(),
            Entry::End => self.start,
            Entry::At(i) => self.vertex(i),
        }
    }

    /// Writes this stroke into `points` as a polyline, curves flattened,
    /// replacing what `points` held.
    fn flatten_into(&self, points: &mut Vec<[f32; 2]>) {
        points.clear();
        points.push(self.start);
        for segment in &self.segments {
            let from = *points.last().expect("starts with a point");
            match *segment {
                Segment::Line(p) => points.push(p),
                Segment::Cubic(c1, c2, p) => flatten_cubic(points, from, c1, c2, p),
            }
        }
    }

    #[cfg(test)]
    fn flatten(&self) -> Vec<[f32; 2]> {
        let mut points = Vec::new();
        self.flatten_into(&mut points);
        points
    }

    fn length_with(&self, scratch: &mut Vec<[f32; 2]>) -> f32 {
        self.flatten_into(scratch);
        scratch.windows(2).map(|w| distance(w[0], w[1])).sum()
    }

    fn reversed(&self) -> Self {
        let segments = (0..self.segments.len())
            .rev()
            .map(|k| match self.segments[k] {
                Segment::Line(_) => Segment::Line(self.vertex(k)),
                Segment::Cubic(c1, c2, _) => Segment::Cubic(c2, c1, self.vertex(k)),
            })
            .collect();
        Self {
            start: self.end(),
            segments,
        }
    }

    /// A closed stroke started at vertex `i` instead.
    fn rotated(mut self, i: usize) -> Self {
        let start = self.vertex(i);
        self.segments.rotate_left(i);
        self.start = start;
        self
    }
}

/// Every subpath of every shape in `doc`, in picture pixels.
pub(super) fn doc_strokes(doc: &VectorDoc) -> Vec<Stroke> {
    let mut strokes = Vec::new();
    let mut flush = |stroke: &mut Option<Stroke>| {
        if let Some(s) = stroke.take()
            && !s.segments.is_empty()
        {
            strokes.push(s);
        }
    };
    for shape in &doc.shapes {
        for subpath in &shape.path.subpaths {
            let mut stroke: Option<Stroke> = None;
            for cmd in &subpath.commands {
                match *cmd {
                    PathCmd::MoveTo(p) => {
                        flush(&mut stroke);
                        stroke = Some(Stroke {
                            start: point(p),
                            segments: Vec::new(),
                        });
                    }
                    PathCmd::LineTo(p) => {
                        if let Some(s) = &mut stroke {
                            s.segments.push(Segment::Line(point(p)));
                        }
                    }
                    PathCmd::CubicTo(c1, c2, p) => {
                        if let Some(s) = &mut stroke {
                            s.segments
                                .push(Segment::Cubic(point(c1), point(c2), point(p)));
                        }
                    }
                    PathCmd::Close => {
                        if let Some(s) = &mut stroke
                            && distance(s.start, s.end()) > 1e-3
                        {
                            s.segments.push(Segment::Line(s.start));
                        }
                    }
                }
            }
            flush(&mut stroke);
        }
    }
    strokes
}

fn point(p: vtracer::PointF64) -> [f32; 2] {
    [p.x as f32, p.y as f32]
}

fn distance(a: [f32; 2], b: [f32; 2]) -> f32 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

/// Drops strokes shorter than `min_length`, then keeps the `max_strokes`
/// longest, when set. Returns the kept strokes along with their total length.
pub(super) fn filter_strokes(
    strokes: Vec<Stroke>,
    min_length: f32,
    max_strokes: Option<usize>,
) -> (Vec<Stroke>, f32) {
    let mut scratch = Vec::new();
    let mut kept: Vec<(f32, Stroke)> = strokes
        .into_iter()
        .map(|s| (s.length_with(&mut scratch), s))
        .filter(|(len, _)| *len >= min_length && *len > 0.0)
        .collect();
    if let Some(max) = max_strokes
        && kept.len() > max
    {
        kept.sort_by(|a, b| b.0.total_cmp(&a.0));
        kept.truncate(max);
    }
    let total_length = kept.iter().map(|(len, _)| *len).sum();
    (kept.into_iter().map(|(_, s)| s).collect(), total_length)
}

/// Orders `strokes` for one pass of the pen starting near `from`: each next
/// stroke is the one whose entry is nearest where the pen stands, an open
/// stroke entered from whichever end is nearer and a closed one from the
/// nearest of a few of its vertices, rotated to start there.
pub(super) fn order_strokes(mut strokes: Vec<Stroke>, from: [f32; 2]) -> Vec<Stroke> {
    let mut ordered = Vec::with_capacity(strokes.len());
    let mut pen = from;
    while !strokes.is_empty() {
        let mut best = (f32::INFINITY, 0usize, Entry::Start);
        for (i, stroke) in strokes.iter().enumerate() {
            let (d, entry) = nearest_entry(stroke, pen);
            if d < best.0 {
                best = (d, i, entry);
            }
        }
        let stroke = entered(strokes.swap_remove(best.1), best.2);
        pen = stroke.end();
        ordered.push(stroke);
    }
    ordered
}

/// Orders `strokes` along `route`, the points where the frame before entered
/// each of its strokes, in pen order, so a video's pen keeps its path from
/// frame to frame. Each route point takes the stroke whose entry lies nearest
/// it, if within `reach`, entered there; each stroke left over goes where it
/// adds the least jump. An empty route starts the pen at the top left.
pub(super) fn order_along(mut strokes: Vec<Stroke>, route: &[[f32; 2]], reach: f32) -> Vec<Stroke> {
    let mut ordered = Vec::with_capacity(strokes.len());
    let mut pen = route.first().copied().unwrap_or([0.0, 0.0]);
    for &point in route {
        let best = strokes
            .iter()
            .enumerate()
            .map(|(i, stroke)| (nearest_entry(stroke, point), i))
            .min_by(|a, b| a.0.0.total_cmp(&b.0.0));
        let Some(((d, entry), i)) = best else { break };
        if !d.is_finite() || d > reach {
            continue;
        }
        let stroke = entered(strokes.swap_remove(i), entry);
        pen = stroke.end();
        ordered.push(stroke);
    }
    if ordered.is_empty() {
        return order_strokes(strokes, pen);
    }
    for stroke in order_strokes(strokes, pen) {
        insert_cheapest(&mut ordered, stroke);
    }
    ordered
}

/// Inserts `stroke` into the pass `ordered` where it lengthens the jumps
/// least, entered nearest the end of the stroke before it.
fn insert_cheapest(ordered: &mut Vec<Stroke>, stroke: Stroke) {
    let n = ordered.len();
    let mut best = (f32::INFINITY, 0, Entry::Start);
    for k in 0..n {
        let from = ordered[k].end();
        let to = ordered[(k + 1) % n].start;
        let (into, entry) = nearest_entry(&stroke, from);
        let exit = stroke.exit_for(entry);
        let cost = into + distance(exit, to) - distance(from, to);
        if cost < best.0 {
            best = (cost, k + 1, entry);
        }
    }
    ordered.insert(best.1, entered(stroke, best.2));
}

fn entered(stroke: Stroke, entry: Entry) -> Stroke {
    match entry {
        Entry::Start => stroke,
        Entry::End => stroke.reversed(),
        Entry::At(i) => stroke.rotated(i),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Entry {
    Start,
    End,
    /// A closed stroke entered at this vertex.
    At(usize),
}

fn nearest_entry(stroke: &Stroke, pen: [f32; 2]) -> (f32, Entry) {
    if stroke.is_closed() {
        let count = stroke.segments.len();
        let step = (count / ENTRY_CANDIDATES).max(1);
        (0..count)
            .step_by(step)
            .map(|i| (distance(stroke.vertex(i), pen), Entry::At(i)))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .expect("a closed stroke has segments")
    } else {
        let start = distance(stroke.start, pen);
        let end = distance(stroke.end(), pen);
        if end < start {
            (end, Entry::End)
        } else {
            (start, Entry::Start)
        }
    }
}

/// The length of every jump the pen makes over one pass through `strokes`,
/// including the one from the end of the last back to the start of the first.
pub(super) fn jump_length(strokes: &[Stroke]) -> f32 {
    let (Some(first), Some(last)) = (strokes.first(), strokes.last()) else {
        return 0.0;
    };
    let between: f32 = strokes
        .windows(2)
        .map(|w| distance(w[0].end(), w[1].start))
        .sum();
    between + distance(last.end(), first.start)
}

/// SVG path data drawing `strokes` in order, one subpath each.
pub(super) fn path_data(strokes: &[Stroke]) -> String {
    let mut d = String::new();
    let mut num = String::with_capacity(16);
    let mut put = |letter: char, points: &[[f32; 2]]| {
        if !d.is_empty() {
            d.push(' ');
        }
        d.push(letter);
        for p in points {
            d.push(' ');
            write_coordinate(&mut d, &mut num, p[0]);
            d.push(' ');
            write_coordinate(&mut d, &mut num, p[1]);
        }
    };
    for stroke in strokes {
        put('M', &[stroke.start]);
        for segment in &stroke.segments {
            match *segment {
                Segment::Line(p) => put('L', &[p]),
                Segment::Cubic(c1, c2, p) => put('C', &[c1, c2, p]),
            }
        }
    }
    d
}

/// Appends a coordinate to a hundredth of a pixel, without trailing zeros.
fn write_coordinate(out: &mut String, buf: &mut String, v: f32) {
    buf.clear();
    let _ = write!(buf, "{v:.2}");
    let s = buf.trim_end_matches('0').trim_end_matches('.');
    out.push_str(if s == "-0" { "0" } else { s });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x: f32, y: f32, side: f32) -> Stroke {
        Stroke {
            start: [x, y],
            segments: vec![
                Segment::Line([x + side, y]),
                Segment::Line([x + side, y + side]),
                Segment::Line([x, y + side]),
                Segment::Line([x, y]),
            ],
        }
    }

    fn line(from: [f32; 2], to: [f32; 2]) -> Stroke {
        Stroke {
            start: from,
            segments: vec![Segment::Line(to)],
        }
    }

    #[test]
    fn short_strokes_are_dropped_and_the_longest_kept() {
        let strokes = vec![
            square(0.0, 0.0, 1.0),
            square(0.0, 0.0, 10.0),
            square(0.0, 0.0, 5.0),
        ];
        let (kept_min, len_min) = filter_strokes(strokes.clone(), 8.0, None);
        assert_eq!(kept_min.len(), 2);
        assert!((len_min - 60.0).abs() < 1e-3);
        let (kept_max, len_max) = filter_strokes(strokes, 0.0, Some(1));
        assert_eq!(kept_max, vec![square(0.0, 0.0, 10.0)]);
        assert!((len_max - 40.0).abs() < 1e-3);
    }

    #[test]
    fn the_pen_visits_the_nearest_stroke_next() {
        let far = line([100.0, 0.0], [110.0, 0.0]);
        let near = line([20.0, 0.0], [10.0, 0.0]);
        let ordered = order_strokes(vec![far.clone(), near], [0.0, 0.0]);
        // The near line is entered from its nearer end, so it is reversed.
        assert_eq!(ordered[0], line([10.0, 0.0], [20.0, 0.0]));
        assert_eq!(ordered[1], far);
    }

    #[test]
    fn a_frame_follows_the_route_of_the_frame_before() {
        // Nearest-first from the top left would take a, b, c; the route
        // from the frame before goes c, a, b.
        let a = line([0.0, 10.0], [0.0, 20.0]);
        let b = line([10.0, 10.0], [10.0, 20.0]);
        let c = square(50.0, 50.0, 10.0);
        let route = [[61.0, 61.0], [1.0, 21.0], [10.0, 9.0]];
        let ordered = order_along(vec![a.clone(), b.clone(), c], &route, 5.0);
        assert_eq!(ordered[0].start, [60.0, 60.0]);
        assert_eq!(ordered[1], a.reversed());
        assert_eq!(ordered[2], b);
    }

    #[test]
    fn a_stroke_off_the_route_goes_where_it_adds_the_least_jump() {
        let a = line([0.0, 0.0], [10.0, 0.0]);
        let b = line([100.0, 0.0], [110.0, 0.0]);
        let new = line([12.0, 5.0], [20.0, 5.0]);
        let route = [[100.0, 1.0], [0.0, 1.0], [500.0, 500.0]];
        let ordered = order_along(vec![a.clone(), b.clone(), new.clone()], &route, 5.0);
        // Between the end of b and the start of a, entered from its far end.
        assert_eq!(ordered, vec![b, new.reversed(), a]);
    }

    #[test]
    fn a_closed_stroke_starts_where_the_pen_enters_it() {
        let ordered = order_strokes(vec![square(0.0, 0.0, 10.0)], [11.0, 11.0]);
        let loop_ = &ordered[0];
        assert_eq!(loop_.start, [10.0, 10.0]);
        assert_eq!(loop_.end(), loop_.start);
        assert!((loop_.length_with(&mut Vec::new()) - 40.0).abs() < 1e-4);
    }

    #[test]
    fn a_reversed_curve_traces_the_same_points_backwards() {
        let curve = Stroke {
            start: [0.0, 0.0],
            segments: vec![
                Segment::Line([2.0, 0.0]),
                Segment::Cubic([4.0, 0.0], [6.0, 3.0], [6.0, 6.0]),
            ],
        };
        let mut backwards = curve.reversed().flatten();
        backwards.reverse();
        for (a, b) in curve.flatten().iter().zip(&backwards) {
            assert!(distance(*a, *b) < 1e-4, "{a:?} {b:?}");
        }
    }

    #[test]
    fn jumps_include_the_wrap_back_to_the_start() {
        let strokes = vec![line([0.0, 0.0], [10.0, 0.0]), line([10.0, 5.0], [0.0, 5.0])];
        assert!((jump_length(&strokes) - 10.0).abs() < 1e-4);
    }

    #[test]
    fn subpaths_become_strokes_closed_at_their_start() {
        use vtracer::PointF64;
        use vtracer::ir::{MultiPath, Paint, Shape, SubPath};
        let p = |x: f64, y: f64| PointF64::new(x, y);
        let mut path = MultiPath::new();
        path.push(SubPath {
            commands: vec![
                PathCmd::MoveTo(p(0.0, 0.0)),
                PathCmd::LineTo(p(4.0, 0.0)),
                PathCmd::CubicTo(p(4.0, 2.0), p(4.0, 2.0), p(4.0, 4.0)),
                PathCmd::Close,
            ],
        });
        let mut doc = VectorDoc::new(4, 4);
        doc.shapes.push(Shape {
            paint: Paint::Solid(vtracer::Color::new(0, 0, 0)),
            path,
        });
        let strokes = doc_strokes(&doc);
        assert_eq!(strokes.len(), 1);
        assert_eq!(
            strokes[0].segments,
            vec![
                Segment::Line([4.0, 0.0]),
                Segment::Cubic([4.0, 2.0], [4.0, 2.0], [4.0, 4.0]),
                Segment::Line([0.0, 0.0]),
            ]
        );
    }

    #[test]
    fn path_data_keeps_curves_and_rounds_to_hundredths() {
        let stroke = Stroke {
            start: [0.0, 0.5],
            segments: vec![Segment::Cubic([1.004, 2.0], [3.0, -0.001], [4.25, 5.0])],
        };
        assert_eq!(
            path_data(&[stroke.clone(), stroke]),
            "M 0 0.5 C 1 2 3 0 4.25 5 M 0 0.5 C 1 2 3 0 4.25 5"
        );
    }
}
