//! `Drawing` — a line drawing read from an SVG file, flattened into a table a
//! phase can trace.

use std::borrow::Cow;
use std::collections::HashMap;
use std::result::Result as StdResult;
use std::sync::Arc;

use deserr::{DeserializeError, ErrorKind, IntoValue, Map, ValuePointerRef};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::patch::Patch;
use crate::types::{CableSource, Connect, LaneExpansion, PreviousIds};

mod morph;

use morph::MorphPair;

/// Points in a traced drawing, spaced evenly along its length.
pub const DRAWING_TABLE_LEN: usize = 8192;

/// Maximum/fallback line segments a curve is flattened into (and the fixed
/// step count used by [`flatten_cubic`]).
const CURVE_STEPS: usize = 32;

/// Half the side of the square a drawing is fitted into, in volts.
pub const DRAWING_HALF_SPAN: f32 = 5.0;

/// Endpoint tolerance (in volts) for treating a stroke as closed or two
/// adjacent strokes as continuous without lifting the pen.
pub(super) const CLOSED_EPS: f32 = 1e-4;

/// Maps `phase` (wrapping into `0..1`) to a `(table_index, frac)` pair for
/// linear interpolation across a `DRAWING_TABLE_LEN` table.
#[inline]
pub(super) fn table_pos(phase: f32) -> (usize, f32) {
    let wrapped = phase - phase.floor();
    let pos = if wrapped.is_finite() {
        wrapped * DRAWING_TABLE_LEN as f32
    } else {
        0.0
    };
    let i = (pos as usize).min(DRAWING_TABLE_LEN - 1);
    (i, pos - i as f32)
}

/// One frame's pen positions, evenly spaced along its length and fitted to
/// ±5 V with every other frame of its drawing, with y pointing up.
#[derive(Debug)]
struct Frame {
    points: Box<[[f32; 2]]>,
    /// Whether the pen lifts between point `i` and the next one (wrapping),
    /// where the frame jumps between strokes instead of drawing a line.
    lifts: Box<[bool]>,
}

type Stroke = Vec<[f32; 2]>;

/// Flatness tolerance for adaptive curve flattening, as a fraction of the
/// drawing's overall extent (0.0002 × 10 V = 2 mV max chord error).
const CURVE_FLATNESS_FRAC: f32 = 2e-4;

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

/// Maps a point of the SVG onto the ±5 V square every frame shares.
struct Fit {
    center: [f32; 2],
    scale: f32,
    /// Width divided by height of the fitted box.
    aspect: f32,
}

#[derive(Clone, Copy)]
enum AlignAxis {
    Min,
    Mid,
    Max,
}

#[derive(Clone, Copy)]
enum AspectRule {
    None,
    Align {
        x: AlignAxis,
        y: AlignAxis,
        slice: bool,
    },
}

impl Default for AspectRule {
    fn default() -> Self {
        Self::Align {
            x: AlignAxis::Mid,
            y: AlignAxis::Mid,
            slice: false,
        }
    }
}

fn parse_preserve_aspect_ratio(value: &str) -> AspectRule {
    let mut tokens = value.split_whitespace().peekable();
    if tokens.peek().copied() == Some("defer") {
        tokens.next();
    }
    let Some(align) = tokens.next() else {
        return AspectRule::default();
    };
    let slice = match (tokens.next(), tokens.next()) {
        (None | Some("meet"), None) => false,
        (Some("slice"), None) => true,
        _ => return AspectRule::default(),
    };
    if align == "none" {
        return AspectRule::None;
    }
    let parse_axis = |s: &str| match s {
        "Min" => Some(AlignAxis::Min),
        "Mid" => Some(AlignAxis::Mid),
        "Max" => Some(AlignAxis::Max),
        _ => None,
    };
    let (Some(x), Some(y)) = (
        align
            .strip_prefix('x')
            .and_then(|rest| rest.get(..3))
            .and_then(parse_axis),
        align
            .get(4..)
            .and_then(|rest| rest.strip_prefix('Y'))
            .and_then(parse_axis),
    ) else {
        return AspectRule::default();
    };
    AspectRule::Align { x, y, slice }
}

impl Fit {
    /// Fits the SVG's `viewBox` (`vb_w × vb_h`) as mapped by `usvg` into
    /// `[0, tree_w] × [0, tree_h]` under `aspect_rule` uniformly into ±5 V.
    fn from_view_box(
        tree_w: f32,
        tree_h: f32,
        vb_w: f32,
        vb_h: f32,
        aspect_rule: AspectRule,
    ) -> Option<Self> {
        if !(tree_w.is_finite()
            && tree_h.is_finite()
            && tree_w > 0.0
            && tree_h > 0.0
            && vb_w.is_finite()
            && vb_h.is_finite()
            && vb_w > 0.0
            && vb_h > 0.0)
        {
            return None;
        }
        let align_center = |tree: f32, mapped: f32, axis: AlignAxis| match axis {
            AlignAxis::Min => mapped * 0.5,
            AlignAxis::Mid => tree * 0.5,
            AlignAxis::Max => tree - mapped * 0.5,
        };
        let (mapped_w, mapped_h, center, raw_aspect) = match aspect_rule {
            AspectRule::None => (
                tree_w,
                tree_h,
                [tree_w * 0.5, tree_h * 0.5],
                tree_w / tree_h,
            ),
            AspectRule::Align { x, y, slice } => {
                let s = if slice {
                    (tree_w / vb_w).max(tree_h / vb_h)
                } else {
                    (tree_w / vb_w).min(tree_h / vb_h)
                };
                let mw = vb_w * s;
                let mh = vb_h * s;
                (
                    mw,
                    mh,
                    [align_center(tree_w, mw, x), align_center(tree_h, mh, y)],
                    vb_w / vb_h,
                )
            }
        };
        let extent = mapped_w.max(mapped_h);
        let aspect = if raw_aspect.is_finite() && raw_aspect > 0.0 {
            raw_aspect
        } else {
            1.0
        };
        (extent.is_finite() && extent > 0.0).then(|| Self {
            center,
            scale: 2.0 * DRAWING_HALF_SPAN / extent,
            aspect,
        })
    }

    /// The fit of every stroke of every frame and shared shapes, or `None` if
    /// they cover no area. Used when the SVG declares no `viewBox`.
    fn of(own_frames: &[Vec<Stroke>], shared: &[Stroke]) -> Option<Self> {
        let (mut min, mut max) = ([f32::INFINITY; 2], [f32::NEG_INFINITY; 2]);
        for p in own_frames.iter().flatten().chain(shared.iter()).flatten() {
            min[0] = min[0].min(p[0]);
            min[1] = min[1].min(p[1]);
            max[0] = max[0].max(p[0]);
            max[1] = max[1].max(p[1]);
        }
        let w = max[0] - min[0];
        let h = max[1] - min[1];
        let extent = w.max(h);
        let raw_aspect = if w > 0.0 && h > 0.0 { w / h } else { 1.0 };
        let aspect = if raw_aspect.is_finite() && raw_aspect > 0.0 {
            raw_aspect
        } else {
            1.0
        };
        (extent.is_finite() && extent > 0.0).then(|| Self {
            center: [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5],
            scale: 2.0 * DRAWING_HALF_SPAN / extent,
            aspect,
        })
    }

    #[inline]
    fn apply(&self, p: &[f32; 2]) -> [f32; 2] {
        [
            (p[0] - self.center[0]) * self.scale,
            (self.center[1] - p[1]) * self.scale,
        ]
    }
}

impl Frame {
    /// A frame with nothing drawn, holding the pen at the center.
    fn blank() -> Self {
        Self {
            points: vec![[0.0; 2]; DRAWING_TABLE_LEN].into_boxed_slice(),
            lifts: vec![false; DRAWING_TABLE_LEN].into_boxed_slice(),
        }
    }

    fn from_strokes(own: &[Stroke], shared: &[Stroke], fit: &Fit) -> Self {
        let total_strokes = own.len() + shared.len();
        if total_strokes == 0 {
            return Self::blank();
        }
        let stroke_at = |idx: usize| -> &Stroke {
            if idx < own.len() {
                &own[idx]
            } else {
                &shared[idx - own.len()]
            }
        };

        // Total drawn length across all strokes; jumps between strokes take no
        // length, so the pen spends no time on them.
        let mut total = 0.0f64;
        for s in own.iter().chain(shared.iter()) {
            for w in s.windows(2) {
                total += distance_f64(&w[0], &w[1]);
            }
        }
        if !total.is_finite() || total <= 0.0 {
            return Self::blank();
        }

        let mut points = Vec::with_capacity(DRAWING_TABLE_LEN);
        let mut lifts = vec![false; DRAWING_TABLE_LEN];
        let mut stroke = 0usize;
        let mut seg = 0usize;
        let mut seg_start = 0.0f64;
        let s0 = stroke_at(0);
        let mut seg_len = distance_f64(&s0[0], &s0[1]);
        let mut seg_a = fit.apply(&s0[0]);
        let mut seg_b = fit.apply(&s0[1]);
        let mut prev_stroke = 0usize;
        let inv_table = total / DRAWING_TABLE_LEN as f64;

        for k in 0..DRAWING_TABLE_LEN {
            let target = inv_table * k as f64;
            loop {
                let s = stroke_at(stroke);
                if target <= seg_start + seg_len
                    || (stroke + 1 == total_strokes && seg + 2 == s.len())
                {
                    let t = if seg_len > 0.0 {
                        ((target - seg_start) / seg_len).clamp(0.0, 1.0) as f32
                    } else {
                        0.0
                    };
                    points.push([
                        seg_a[0] + (seg_b[0] - seg_a[0]) * t,
                        seg_a[1] + (seg_b[1] - seg_a[1]) * t,
                    ]);
                    if k > 0 && stroke != prev_stroke {
                        lifts[k - 1] = true;
                    }
                    prev_stroke = stroke;
                    break;
                }
                seg_start += seg_len;
                seg += 1;
                if seg + 1 == s.len() {
                    seg = 0;
                    stroke += 1;
                }
                let ns = stroke_at(stroke);
                seg_len = distance_f64(&ns[seg], &ns[seg + 1]);
                seg_a = fit.apply(&ns[seg]);
                seg_b = fit.apply(&ns[seg + 1]);
            }
        }

        let first = fit.apply(&stroke_at(0)[0]);
        let last = fit.apply(
            stroke_at(total_strokes - 1)
                .last()
                .expect("strokes hold 2+ points"),
        );
        let closed = distance(&first, &last) <= CLOSED_EPS;
        lifts[DRAWING_TABLE_LEN - 1] = !closed;
        Self {
            points: points.into_boxed_slice(),
            lifts: lifts.into_boxed_slice(),
        }
    }
}

/// A drawing's frames, each traced as its own table, pairwise morph tables
/// between neighbouring frames, aspect ratio, and the rate they play at.
#[derive(Debug)]
pub struct DrawingTable {
    frames: Box<[Frame]>,
    morphs: Box<[MorphPair]>,
    fps: f32,
    aspect: f32,
}

impl DrawingTable {
    /// Parses `svg` and traces every visible shape in document order, each
    /// stroke followed by the next with the pen lifted between them. With two
    /// or more top-level groups, each one is a frame, and shapes outside them
    /// are drawn in every frame.
    pub fn from_svg(svg: &str) -> StdResult<Self, String> {
        Self::from_svg_with_morphs(svg, true)
    }

    /// Like [`Self::from_svg`], but skips building pairwise morph tables when
    /// `build_morphs` is `false` (for drawings played without `blend: true`).
    pub fn from_svg_with_morphs(svg: &str, build_morphs: bool) -> StdResult<Self, String> {
        let parsed = parse_svg_tree(svg)?;
        let (own_frames, shared) = extract_strokes(&parsed.tree, &parsed.frame_ids);
        let has_strokes = !shared.is_empty() || own_frames.iter().any(|f| !f.is_empty());
        let fit = if let Some([vb_w, vb_h]) = parsed.view_box {
            let size = parsed.tree.size();
            Fit::from_view_box(size.width(), size.height(), vb_w, vb_h, parsed.aspect_rule)
                .or_else(|| Fit::of(&own_frames, &shared))
        } else {
            Fit::of(&own_frames, &shared)
        };
        let aspect = fit.as_ref().map_or(1.0, |f| f.aspect);
        let (frames, morphs) = match fit {
            Some(fit) if has_strokes => {
                let frames =
                    parallel_map(&own_frames, 4, |f| Frame::from_strokes(f, &shared, &fit))
                        .into_boxed_slice();
                let morphs = if build_morphs {
                    morph::build_morph_pairs(&own_frames, &shared, &fit)
                } else {
                    Box::default()
                };
                (frames, morphs)
            }
            _ => (Box::default(), Box::default()),
        };
        Ok(Self {
            frames,
            morphs,
            fps: parsed.fps,
            aspect,
        })
    }

    /// Whether this table is ready for blended playback (`trace_blended`).
    pub fn has_morphs(&self) -> bool {
        self.frames.len() < 2 || !self.morphs.is_empty()
    }

    /// Width divided by height of the drawing's fitted bounds (`viewBox` when
    /// present, otherwise the union of all strokes' bounds).
    pub fn aspect(&self) -> f32 {
        self.aspect
    }

    /// Continuous frame position `seconds` into the drawing, before wrapping.
    fn frame_pos(&self, seconds: f32) -> f64 {
        let pos = f64::from(seconds) * f64::from(self.fps);
        if pos.is_finite() { pos } else { 0.0 }
    }

    /// The pen position at `phase`, which wraps into 0–1, on frame `frame`,
    /// which wraps both ways around the drawing's frames.
    #[inline]
    pub fn trace(&self, phase: f32, frame: i64) -> [f32; 2] {
        let count = self.frames.len();
        if count == 0 {
            return [0.0, 0.0];
        }
        let f = &self.frames[frame.rem_euclid(count as i64) as usize];
        let (i, t) = table_pos(phase);
        let a = f.points[i];
        if f.lifts[i] {
            return a;
        }
        let b = f.points[(i + 1) % DRAWING_TABLE_LEN];
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }

    /// The pen position at `phase`, blending smoothly across adjacent frames at
    /// continuous position `frame_pos` (wrapping both ways). Falls back to
    /// stepped frames when built without morph tables.
    #[inline]
    fn trace_blended(&self, phase: f32, frame_pos: f64) -> [f32; 2] {
        let count = self.morphs.len();
        if count == 0 {
            let frame = if frame_pos.is_finite() {
                frame_pos.floor() as i64
            } else {
                0
            };
            return self.trace(phase, frame);
        }
        let pos = if frame_pos.is_finite() {
            frame_pos
        } else {
            0.0
        };
        let wrapped = pos.rem_euclid(count as f64);
        let wrapped = if wrapped >= count as f64 {
            0.0
        } else {
            wrapped
        };
        let idx = wrapped as usize;
        let frac = (wrapped - idx as f64) as f32;
        self.morphs[idx].trace(phase, frac)
    }
}

/// Frames a second when the root gives no `data-fps`, so frames drawn by
/// hand as layers count in seconds.
const DEFAULT_FPS: f32 = 1.0;

/// Prefix of the ids given to top-level groups that have none.
const FRAME_ID_PREFIX: &str = "shoreline-frame-";

struct ParsedSvg {
    tree: usvg::Tree,
    frame_ids: Vec<String>,
    fps: f32,
    /// `(width, height)` of the root's `viewBox` when valid.
    view_box: Option<[f32; 2]>,
    /// Root `preserveAspectRatio` rule governing how `usvg` mapped `viewBox`
    /// into `tree.size()`.
    aspect_rule: AspectRule,
}

fn parse_view_box_size(value: &str) -> Option<[f32; 2]> {
    let mut nums = value
        .split(|c: char| c.is_ascii_whitespace() || c == ',')
        .filter(|s| !s.is_empty())
        .map(|s| s.parse::<f32>().ok());
    let (Some(Some(x)), Some(Some(y)), Some(Some(w)), Some(Some(h)), None) = (
        nums.next(),
        nums.next(),
        nums.next(),
        nums.next(),
        nums.next(),
    ) else {
        return None;
    };
    (x.is_finite() && y.is_finite() && w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0)
        .then_some([w, h])
}

/// Parses `svg` into a [`usvg::Tree`], identifying top-level `<g>` frame groups,
/// the root's `data-fps`, and any valid `viewBox`. Reuses the `roxmltree`
/// document directly when every frame group already carries a unique non-empty id.
fn parse_svg_tree(svg: &str) -> StdResult<ParsedSvg, String> {
    let unreadable = |e: &dyn std::fmt::Display| format!("not a readable SVG drawing: {e}");
    let doc = roxmltree::Document::parse_with_options(
        svg,
        roxmltree::ParsingOptions {
            allow_dtd: true,
            ..Default::default()
        },
    )
    .map_err(|e| unreadable(&e))?;
    let root = doc.root_element();
    let view_box = root.attribute("viewBox").and_then(parse_view_box_size);
    let aspect_rule = root
        .attribute("preserveAspectRatio")
        .map_or_else(AspectRule::default, parse_preserve_aspect_ratio);
    let fps = root
        .attribute("data-fps")
        .and_then(|v| v.trim().parse::<f32>().ok())
        .filter(|fps| fps.is_finite() && *fps > 0.0)
        .unwrap_or(DEFAULT_FPS);
    let root_ns = root.tag_name().namespace();
    let groups: Vec<_> = root
        .children()
        .filter(|n| {
            n.is_element() && n.tag_name().name() == "g" && n.tag_name().namespace() == root_ns
        })
        .collect();

    let mut seen_frame_ids = std::collections::HashSet::with_capacity(groups.len());
    let needs_rewrite = groups.len() >= 2
        && groups.iter().any(|g| {
            g.attribute("id")
                .filter(|id| !id.is_empty())
                .is_none_or(|id| !seen_frame_ids.insert(id))
        });
    if !needs_rewrite {
        let frame_ids = if groups.len() < 2 {
            Vec::new()
        } else {
            groups
                .iter()
                .map(|g| g.attribute("id").unwrap_or_default().to_string())
                .collect()
        };
        let tree = usvg::Tree::from_xmltree(&doc, &usvg::Options::default())
            .map_err(|e| unreadable(&e))?;
        return Ok(ParsedSvg {
            tree,
            frame_ids,
            fps,
            view_box,
            aspect_rule,
        });
    }

    // Reserve every existing non-empty id in the document (borrowing directly
    // from `doc`) so generated frame ids never collide with any element.
    let used_ids: std::collections::HashSet<&str> = doc
        .descendants()
        .filter_map(|n| n.attribute("id").filter(|id| !id.is_empty()))
        .collect();
    let mut claimed_frame_ids: std::collections::HashSet<&str> =
        std::collections::HashSet::with_capacity(groups.len());
    let mut next_gen = 0usize;
    let mut marked = String::with_capacity(svg.len() + groups.len() * 32);
    let mut copied = 0;
    let mut frame_ids = Vec::with_capacity(groups.len());
    for group in &groups {
        if let Some(id) = group.attribute("id").filter(|id| !id.is_empty())
            && claimed_frame_ids.insert(id)
        {
            frame_ids.push(id.to_string());
            continue;
        }
        let id = loop {
            let candidate = format!("{FRAME_ID_PREFIX}{next_gen}");
            next_gen += 1;
            if !used_ids.contains(candidate.as_str()) {
                break candidate;
            }
        };
        if let Some(attr) = group.attribute_node("id") {
            let range = attr.range();
            if range.start < copied || range.end > svg.len() {
                return Err(unreadable(&"cannot rewrite frame group ids in place"));
            }
            marked.push_str(&svg[copied..range.start]);
            marked.push_str(&format!(r#"id="{id}""#));
            copied = range.end;
        } else {
            // After the tag name: `<` plus the name as written, prefix included.
            let start = group.range().start;
            if start < copied || !svg.get(start..).is_some_and(|s| s.starts_with('<')) {
                return Err(unreadable(&"cannot rewrite frame group ids in place"));
            }
            let name_end = svg[start + 1..]
                .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
                .map_or(svg.len(), |n| start + 1 + n);
            marked.push_str(&svg[copied..name_end]);
            marked.push_str(&format!(r#" id="{id}""#));
            copied = name_end;
        }
        frame_ids.push(id);
    }
    marked.push_str(&svg[copied..]);
    // Drop `doc` before `usvg` builds its own tree to keep peak memory lower.
    drop(doc);
    let tree =
        usvg::Tree::from_str(&marked, &usvg::Options::default()).map_err(|e| unreadable(&e))?;
    Ok(ParsedSvg {
        tree,
        frame_ids,
        fps,
        view_box,
        aspect_rule,
    })
}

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

/// Appends the cubic Bézier from `p0` through `c1` and `c2` to `p`, flattened
/// into line segments, to `stroke`; `p0` itself is not appended.
pub fn flatten_cubic(
    stroke: &mut Vec<[f32; 2]>,
    p0: [f32; 2],
    c1: [f32; 2],
    c2: [f32; 2],
    p: [f32; 2],
) {
    flatten_cubic_steps(stroke, p0, c1, c2, p, CURVE_STEPS);
}

#[inline]
fn flatten_cubic_steps(
    stroke: &mut Vec<[f32; 2]>,
    p0: [f32; 2],
    c1: [f32; 2],
    c2: [f32; 2],
    p: [f32; 2],
    steps: usize,
) {
    if steps <= 1 {
        stroke.push(p);
        return;
    }
    let inv = 1.0 / steps as f32;
    for i in 1..=steps {
        let t = i as f32 * inv;
        let u = 1.0 - t;
        let u2 = u * u;
        let t2 = t * t;
        let w0 = u2 * u;
        let w1 = 3.0 * u2 * t;
        let w2 = 3.0 * u * t2;
        let w3 = t2 * t;
        stroke.push([
            w0 * p0[0] + w1 * c1[0] + w2 * c2[0] + w3 * p[0],
            w0 * p0[1] + w1 * c1[1] + w2 * c2[1] + w3 * p[1],
        ]);
    }
}

/// Extracts and flattens every path in `tree`, returning `(own_frames, shared)`.
/// Path flattening runs in parallel across frames when there are many frames.
fn extract_strokes(tree: &usvg::Tree, frame_ids: &[String]) -> (Vec<Vec<Stroke>>, Vec<Stroke>) {
    let id_map: HashMap<&str, usize> = frame_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let mut shared_paths: Vec<&usvg::Path> = Vec::new();
    let mut own_paths: Vec<Vec<&usvg::Path>> = vec![Vec::new(); frame_ids.len()];
    collect_paths(
        tree.root(),
        &id_map,
        None,
        &mut shared_paths,
        &mut own_paths,
    );
    if own_paths.is_empty() {
        own_paths.push(Vec::new());
    }

    let curve_tol = estimate_curve_tolerance(&own_paths, &shared_paths);
    let shared = flatten_path_slice(&shared_paths, curve_tol);
    let own_frames = parallel_map(&own_paths, 4, |paths| flatten_path_slice(paths, curve_tol));
    (own_frames, shared)
}

/// Sorts every visible path reference under `group` into the frame whose
/// top-level group holds it, or into `shared` when no frame does.
fn collect_paths<'a>(
    group: &'a usvg::Group,
    id_map: &HashMap<&str, usize>,
    frame: Option<usize>,
    shared: &mut Vec<&'a usvg::Path>,
    own: &mut [Vec<&'a usvg::Path>],
) {
    for node in group.children() {
        match node {
            usvg::Node::Group(g) => {
                let frame = frame.or_else(|| id_map.get(g.id()).copied());
                collect_paths(g, id_map, frame, shared, own);
            }
            usvg::Node::Path(path) if path.is_visible() => match frame {
                Some(f) => own[f].push(path),
                None => shared.push(path),
            },
            usvg::Node::Path(_) | usvg::Node::Image(_) | usvg::Node::Text(_) => {}
        }
    }
}

/// Estimates the overall canvas extent from each path's precomputed control
/// bounds in O(paths), returning the flatness tolerance for adaptive curve
/// flattening (or `0.0` to fall back to fixed `CURVE_STEPS`).
fn estimate_curve_tolerance(own_paths: &[Vec<&usvg::Path>], shared_paths: &[&usvg::Path]) -> f32 {
    let (mut min_x, mut min_y) = (f32::INFINITY, f32::INFINITY);
    let (mut max_x, mut max_y) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
    for path in own_paths.iter().flatten().chain(shared_paths.iter()) {
        let b = path.data().bounds();
        let t = path.abs_transform();
        let corners = [
            usvg::tiny_skia_path::Point::from_xy(b.left(), b.top()),
            usvg::tiny_skia_path::Point::from_xy(b.right(), b.top()),
            usvg::tiny_skia_path::Point::from_xy(b.left(), b.bottom()),
            usvg::tiny_skia_path::Point::from_xy(b.right(), b.bottom()),
        ];
        for mut c in corners {
            t.map_point(&mut c);
            min_x = min_x.min(c.x);
            min_y = min_y.min(c.y);
            max_x = max_x.max(c.x);
            max_y = max_y.max(c.y);
        }
    }
    let extent = (max_x - min_x).max(max_y - min_y);
    if extent.is_finite() && extent > 0.0 {
        extent * CURVE_FLATNESS_FRAC
    } else {
        0.0
    }
}

fn flatten_path_slice(paths: &[&usvg::Path], curve_tol: f32) -> Vec<Stroke> {
    let mut strokes = Vec::new();
    for path in paths {
        flatten_path(path, curve_tol, &mut strokes);
    }
    strokes
}

/// Wang's-formula step count for flattening a quadratic Bézier within `tol`.
#[inline]
fn quad_steps(p0: [f32; 2], c: [f32; 2], p: [f32; 2], tol: f32) -> usize {
    if tol <= 0.0 {
        return CURVE_STEPS;
    }
    let dx = p0[0] - 2.0 * c[0] + p[0];
    let dy = p0[1] - 2.0 * c[1] + p[1];
    let m = (dx * dx + dy * dy).sqrt();
    let n = (m / (4.0 * tol)).sqrt().ceil();
    if n.is_finite() {
        (n as usize).clamp(1, CURVE_STEPS)
    } else {
        CURVE_STEPS
    }
}

/// Wang's-formula step count for flattening a cubic Bézier within `tol`.
#[inline]
fn cubic_steps(p0: [f32; 2], c1: [f32; 2], c2: [f32; 2], p: [f32; 2], tol: f32) -> usize {
    if tol <= 0.0 {
        return CURVE_STEPS;
    }
    let d1x = p0[0] - 2.0 * c1[0] + c2[0];
    let d1y = p0[1] - 2.0 * c1[1] + c2[1];
    let d2x = c1[0] - 2.0 * c2[0] + p[0];
    let d2y = c1[1] - 2.0 * c2[1] + p[1];
    let m2 = (d1x * d1x + d1y * d1y).max(d2x * d2x + d2y * d2y);
    let m = m2.sqrt();
    let n = (0.75 * m / tol).sqrt().ceil();
    if n.is_finite() {
        (n as usize).clamp(1, CURVE_STEPS)
    } else {
        CURVE_STEPS
    }
}

fn push_valid_stroke(strokes: &mut Vec<Stroke>, stroke: Stroke) {
    if stroke.len() < 2 || !stroke.iter().all(|p| p[0].is_finite() && p[1].is_finite()) {
        return;
    }
    let len: f64 = stroke.windows(2).map(|w| distance_f64(&w[0], &w[1])).sum();
    if len.is_finite() && len > 1e-12 {
        strokes.push(stroke);
    }
}

fn flatten_path(path: &usvg::Path, curve_tol: f32, strokes: &mut Vec<Stroke>) {
    use usvg::tiny_skia_path::PathSegment;
    let transform = path.abs_transform();
    let map = |p: usvg::tiny_skia_path::Point| {
        let mut q = p;
        transform.map_point(&mut q);
        [q.x, q.y]
    };
    let mut current: Stroke = Vec::new();
    let mut start = [0.0f32; 2];
    for segment in path.data().segments() {
        match segment {
            PathSegment::MoveTo(p) => {
                push_valid_stroke(strokes, std::mem::take(&mut current));
                start = map(p);
                current.push(start);
            }
            PathSegment::LineTo(p) => current.push(map(p)),
            PathSegment::QuadTo(c, p) => {
                let p0 = *current.last().unwrap_or(&start);
                let (c, p) = (map(c), map(p));
                let steps = quad_steps(p0, c, p, curve_tol);
                if steps <= 1 {
                    current.push(p);
                } else {
                    let inv = 1.0 / steps as f32;
                    for i in 1..=steps {
                        let t = i as f32 * inv;
                        let u = 1.0 - t;
                        let w0 = u * u;
                        let w1 = 2.0 * u * t;
                        let w2 = t * t;
                        current.push([
                            w0 * p0[0] + w1 * c[0] + w2 * p[0],
                            w0 * p0[1] + w1 * c[1] + w2 * p[1],
                        ]);
                    }
                }
            }
            PathSegment::CubicTo(c1, c2, p) => {
                let p0 = *current.last().unwrap_or(&start);
                let (c1, c2, p) = (map(c1), map(c2), map(p));
                let steps = cubic_steps(p0, c1, c2, p, curve_tol);
                flatten_cubic_steps(&mut current, p0, c1, c2, p, steps);
            }
            PathSegment::Close => current.push(start),
        }
    }
    push_valid_stroke(strokes, current);
}

/// A line drawing from an SVG file, named by its path. The engine traces the
/// file into a [`DrawingTable`] on the main thread, outside the patch, and
/// `connect` picks it up from `patch.drawing_data`; until then, and for a
/// path with no table, the pen rests at the center.
#[derive(Clone)]
pub struct Drawing {
    path: String,
    /// File modification time, epoch milliseconds, so an edited file is a new
    /// drawing to the params cache.
    mtime: Option<f64>,
    table: Option<Arc<DrawingTable>>,
}

impl Drawing {
    /// A drawing of `path` with no table until `connect` finds one.
    pub fn new(path: String, mtime: Option<f64>) -> Self {
        Self {
            path,
            mtime,
            table: None,
        }
    }

    /// A drawing traced from `svg` here, needing no patch to find its table.
    #[cfg(test)]
    pub fn from_svg(path: String, svg: &str) -> StdResult<Self, String> {
        Ok(Self {
            path,
            mtime: None,
            table: Some(Arc::new(DrawingTable::from_svg(svg)?)),
        })
    }

    /// Width divided by height of the drawing's fitted bounds.
    #[cfg(test)]
    pub fn aspect(&self) -> f32 {
        self.table.as_ref().map_or(1.0, |t| t.aspect())
    }

    /// Continuous frame position `seconds` into the drawing at its frame rate,
    /// before wrapping; [`Drawing::trace_blended`] wraps it both ways.
    #[inline]
    pub fn frame_pos(&self, seconds: f32) -> f64 {
        self.table.as_ref().map_or(0.0, |t| t.frame_pos(seconds))
    }

    /// The pen position, in volts, at `phase`, which wraps into 0–1, on frame
    /// `frame`. A drawing with nothing visible holds the pen at the center.
    #[inline]
    pub fn trace(&self, phase: f32, frame: i64) -> [f32; 2] {
        self.table
            .as_ref()
            .map_or([0.0, 0.0], |t| t.trace(phase, frame))
    }

    /// The pen position, in volts, at `phase`, morphing smoothly between
    /// adjacent frames at continuous frame position `frame_pos`.
    #[inline]
    pub fn trace_blended(&self, phase: f32, frame_pos: f64) -> [f32; 2] {
        self.table
            .as_ref()
            .map_or([0.0, 0.0], |t| t.trace_blended(phase, frame_pos))
    }
}

impl Connect for Drawing {
    fn apply_default_connections(&mut self) {}
    fn connect(&mut self, patch: &Patch) {
        if let Some(table) = patch.drawing_data.get(&self.path) {
            self.table = Some(Arc::clone(table));
        }
    }
    fn collect_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn collect_lane_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn inject_index_ptr(&mut self, _ptr: *const std::cell::Cell<usize>) {}
    fn expand_lanes(&mut self, _expansion: &LaneExpansion) {}
    fn mark_glides(&mut self, _old: Option<&Self>, _generation: u64, _ids: &dyn PreviousIds) {}
}

impl std::fmt::Debug for Drawing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Drawing")
            .field("path", &self.path)
            .field("frames", &self.table.as_ref().map(|t| t.frames.len()))
            .finish()
    }
}

/// `mtime` takes part, so an edited file is a new drawing.
impl PartialEq for Drawing {
    fn eq(&self, other: &Self) -> bool {
        self.path == other.path && self.mtime == other.mtime
    }
}

#[derive(Serialize, Deserialize)]
struct DrawingSerde {
    path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mtime: Option<f64>,
}

impl Serialize for Drawing {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> StdResult<S::Ok, S::Error> {
        DrawingSerde {
            path: self.path.clone(),
            mtime: self.mtime,
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for Drawing {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> StdResult<Self, D::Error> {
        let data = DrawingSerde::deserialize(deserializer)?;
        Ok(Drawing::new(data.path, data.mtime))
    }
}

impl<E: DeserializeError> deserr::Deserr<E> for Drawing {
    fn deserialize_from_value<V: IntoValue>(
        value: deserr::Value<V>,
        location: ValuePointerRef<'_>,
    ) -> StdResult<Self, E> {
        let deserr::Value::Map(mut map) = value else {
            return Err(deserr::take_cf_content(E::error::<V>(
                None,
                ErrorKind::Unexpected {
                    msg: "Invalid drawing format".to_string(),
                },
                location,
            )));
        };
        let path = map.remove("path").and_then(|v| match v.into_value() {
            deserr::Value::String(s) => Some(s),
            _ => None,
        });
        let mtime = map.remove("mtime").and_then(|v| match v.into_value() {
            deserr::Value::Integer(n) => Some(n as f64),
            deserr::Value::Float(f) => Some(f),
            _ => None,
        });
        let path = path.ok_or_else(|| {
            deserr::take_cf_content(E::error::<V>(
                None,
                ErrorKind::MissingField { field: "path" },
                location,
            ))
        })?;
        Ok(Drawing::new(path, mtime))
    }
}

impl JsonSchema for Drawing {
    fn schema_name() -> Cow<'static, str> {
        Cow::Borrowed("Drawing")
    }

    fn json_schema(_generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
        serde_json::from_value(serde_json::json!({
            "type": "object",
            "properties": {
                "type": { "type": "string", "const": "drawing_ref" },
                "path": { "type": "string" },
                "mtime": { "type": "number" }
            },
            "required": ["type", "path"]
        }))
        .expect("Drawing schema is valid JSON Schema")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn svg(body: &str) -> String {
        format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">{body}</svg>"#)
    }

    fn close(a: [f32; 2], b: [f32; 2]) -> bool {
        distance(&a, &b) < 0.01
    }

    #[test]
    fn a_square_fits_viewbox_to_five_volts_with_y_up() {
        let d = Drawing::from_svg(
            "sq".into(),
            &svg(r#"<path d="M10 10 H90 V90 H10 Z" stroke="black" fill="none"/>"#),
        )
        .unwrap();
        assert!((d.aspect() - 1.0).abs() < 1e-6);
        assert!(close(d.trace(0.0, 0), [-4.0, 4.0]));
        assert!(close(d.trace(0.25, 0), [4.0, 4.0]));
        assert!(close(d.trace(0.5, 0), [4.0, -4.0]));
        assert!(close(d.trace(0.75, 0), [-4.0, -4.0]));
        assert!(close(d.trace(1.0, 0), d.trace(0.0, 0)));
        assert!(close(d.trace(-0.75, 0), d.trace(0.25, 0)));
    }

    #[test]
    fn non_square_viewbox_preserves_aspect_even_with_percent_size() {
        let landscape = Drawing::from_svg(
            "wide".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="100%" height="100%">
                <path d="M0 0 H640 V360 H0 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        let expected_aspect = 640.0 / 360.0;
        let half_y = 5.0 / expected_aspect;
        assert!((landscape.aspect() - expected_aspect).abs() < 1e-5);
        assert!(close(landscape.trace(0.0, 0), [-5.0, half_y]));
        // Perimeter = 2*(640+360) = 2000; top-right at 640/2000 = 0.32.
        assert!(close(landscape.trace(640.0 / 2000.0, 0), [5.0, half_y]));
        assert!(close(landscape.trace(0.5, 0), [5.0, -half_y]));

        let portrait = Drawing::from_svg(
            "tall".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 640">
                <path d="M0 0 H360 V640 H0 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        let portrait_aspect = 360.0 / 640.0;
        let half_x = 5.0 * portrait_aspect;
        assert!((portrait.aspect() - portrait_aspect).abs() < 1e-5);
        assert!(close(portrait.trace(0.0, 0), [-half_x, 5.0]));
        assert!(close(portrait.trace(0.5, 0), [half_x, -5.0]));
    }

    #[test]
    fn without_viewbox_fits_to_stroke_bounds() {
        let d = Drawing::from_svg(
            "novb".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg">
                <path d="M10 20 H90 V60 H10 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        // Width 80, height 40 -> aspect 2.0, X in [-5, 5], Y in [-2.5, 2.5].
        assert!((d.aspect() - 2.0).abs() < 1e-5);
        assert!(close(d.trace(0.0, 0), [-5.0, 2.5]));
        assert!(close(d.trace(0.5, 0), [5.0, -2.5]));
    }

    #[test]
    fn the_pen_jumps_between_strokes_without_drawing() {
        let d = Drawing::from_svg(
            "two".into(),
            &svg(r#"<path d="M0 0 H100 M0 100 H100" stroke="black"/>"#),
        )
        .unwrap();
        // Each stroke takes half the phase, and the jump between them none.
        assert!(close(d.trace(0.25, 0), [0.0, 5.0]));
        assert!(close(d.trace(0.75, 0), [0.0, -5.0]));
        let just_before = d.trace(0.5 - 0.5 / DRAWING_TABLE_LEN as f32, 0);
        assert!(just_before[1] > 4.99, "{just_before:?}");
        // Phase wraps from the end of the second stroke to the start of the first.
        let end = d.trace(1.0 - 0.1 / DRAWING_TABLE_LEN as f32, 0);
        assert!(end[1] < -4.99, "{end:?}");
    }

    #[test]
    fn transforms_and_shapes_are_traced() {
        let d = Drawing::from_svg(
            "circle".into(),
            &svg(r#"<g transform="translate(50 50)"><circle r="40" stroke="black" fill="none"/></g>"#),
        )
        .unwrap();
        for i in 0..16 {
            let p = d.trace(i as f32 / 16.0, 0);
            assert!((p[0].hypot(p[1]) - 4.0).abs() < 0.02, "{p:?}");
        }
    }

    #[test]
    fn an_empty_drawing_holds_the_center() {
        let d = Drawing::from_svg("empty".into(), &svg("")).unwrap();
        assert_eq!(d.trace(0.3, 0), [0.0, 0.0]);
    }

    #[test]
    fn text_that_is_not_svg_is_an_error() {
        assert!(Drawing::from_svg("bad".into(), "hello").is_err());
    }

    /// Two frames, a horizontal line through the middle and a vertical one.
    fn cross_frames(root: &str, extra: &str) -> Drawing {
        Drawing::from_svg(
            "frames".into(),
            &format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" {root}>
                   <g><path d="M0 50 H100" stroke="black"/></g>
                   <g id="up"><path d="M50 100 V0" stroke="black"/></g>{extra}</svg>"#
            ),
        )
        .unwrap()
    }

    const ACROSS: [f32; 2] = [-2.5, 0.0];
    const UP: [f32; 2] = [0.0, -2.5];

    #[test]
    fn top_level_groups_are_frames_that_wrap_both_ways() {
        let d = cross_frames("", "");
        assert!(close(d.trace(0.25, 0), ACROSS));
        assert!(close(d.trace(0.25, 1), UP));
        assert!(close(d.trace(0.25, 2), ACROSS));
        assert!(close(d.trace(0.25, -1), UP));
        assert!(close(d.trace(0.25, -2), ACROSS));
    }

    #[test]
    fn frames_count_in_seconds_at_the_drawing_frame_rate() {
        let d = cross_frames("", "");
        assert_eq!(d.frame_pos(0.99).floor() as i64, 0);
        assert_eq!(d.frame_pos(1.0).floor() as i64, 1);
        assert_eq!(d.frame_pos(-0.5).floor() as i64, -1);
        assert_eq!(d.frame_pos(f32::NAN), 0.0);
        let d = cross_frames(r#"data-fps="12""#, "");
        assert_eq!(d.frame_pos(0.5), 6.0);
        assert_eq!(cross_frames(r#"data-fps="-3""#, "").frame_pos(1.5), 1.5);
    }

    #[test]
    fn every_frame_shares_one_fit() {
        let d = Drawing::from_svg(
            "fit".into(),
            &svg(r#"<g><path d="M40 50 H60" stroke="black"/></g>
                   <g><path d="M0 50 H100" stroke="black"/></g>"#),
        )
        .unwrap();
        assert!(close(d.trace(0.0, 0), [-1.0, 0.0]));
        assert!(close(d.trace(0.0, 1), [-5.0, 0.0]));
    }

    #[test]
    fn shapes_outside_the_frames_are_drawn_in_each() {
        let d = cross_frames("", r#"<path d="M0 0 H100" stroke="black"/>"#);
        for frame in [0, 1] {
            // Each frame's own line, then the shared one, each half the phase.
            assert!(close(d.trace(0.75, frame), [0.0, 5.0]), "{frame}");
        }
    }

    #[test]
    fn a_hidden_group_is_a_frame_with_nothing_of_its_own() {
        let d = cross_frames(
            "",
            r#"<g style="display:none"><path d="M0 0 H100" stroke="black"/></g>"#,
        );
        assert!(close(d.trace(0.25, 2), [0.0, 0.0]));
        assert!(close(d.trace(0.25, 3), ACROSS));
    }

    #[test]
    fn groups_inside_a_single_top_level_group_are_one_frame() {
        let d = Drawing::from_svg(
            "one".into(),
            &svg(r#"<g><g><path d="M0 50 H100" stroke="black"/></g>
                   <g><path d="M50 100 V0" stroke="black"/></g></g>"#),
        )
        .unwrap();
        assert!(close(d.trace(0.25, 1), d.trace(0.25, 0)));
        assert!(close(d.trace(0.625, 0), UP));
    }

    #[test]
    fn an_empty_group_is_a_blank_frame() {
        let d = Drawing::from_svg(
            "blank".into(),
            &svg(r#"<g><path d="M0 50 H100" stroke="black"/></g><g></g>"#),
        )
        .unwrap();
        assert!(close(d.trace(0.25, 1), [0.0, 0.0]));
        assert!(close(d.trace(0.25, 2), ACROSS));
    }

    #[test]
    fn blended_trace_morphs_linearly_and_wraps_both_ways() {
        let d = Drawing::from_svg(
            "bars".into(),
            &svg(r#"<g><path d="M0 0 H100" stroke="black"/></g>
                   <g><path d="M0 100 H100" stroke="black"/></g>"#),
        )
        .unwrap();
        assert!(close(d.trace_blended(0.5, 0.0), [0.0, 5.0]));
        assert!(close(d.trace_blended(0.5, 0.25), [0.0, 2.5]));
        assert!(close(d.trace_blended(0.5, 0.5), [0.0, 0.0]));
        assert!(close(d.trace_blended(0.5, 1.0), [0.0, -5.0]));
        // Wraps from last frame back to first in both directions.
        assert!(close(d.trace_blended(0.5, 1.5), [0.0, 0.0]));
        assert!(close(d.trace_blended(0.5, -0.25), [0.0, 2.5]));
        assert!(close(d.trace_blended(0.5, f64::NAN), [0.0, 5.0]));
    }

    #[test]
    fn closed_loop_alignment_removes_start_offset_and_winding_twist() {
        // Same square: frame 0 starts top-left CW, frame 1 starts bottom-right CCW.
        let d = Drawing::from_svg(
            "twist".into(),
            &svg(
                r#"<g><path d="M10 10 H90 V90 H10 Z" stroke="black" fill="none"/></g>
                   <g><path d="M90 90 V10 H10 V90 Z" stroke="black" fill="none"/></g>"#,
            ),
        )
        .unwrap();
        for i in 0..64 {
            let p = d.trace_blended(i as f32 / 64.0, 0.5);
            let on_perimeter = p[0].abs().max(p[1].abs());
            assert!(
                (on_perimeter - 4.0).abs() < 0.05,
                "mid-morph point collapsed off square perimeter: {p:?}"
            );
        }
    }

    #[test]
    fn open_stroke_alignment_reverses_opposite_direction() {
        let d = Drawing::from_svg(
            "rev".into(),
            &svg(r#"<g><path d="M0 50 H100" stroke="black"/></g>
                   <g><path d="M100 50 H0" stroke="black"/></g>"#),
        )
        .unwrap();
        assert!(close(d.trace_blended(0.0, 0.5), [-5.0, 0.0]));
        assert!(close(d.trace_blended(0.5, 0.5), [0.0, 0.0]));
        assert!(close(d.trace_blended(1.0 - 1e-4, 0.5), [5.0, 0.0]));
    }

    #[test]
    fn multi_stroke_reordering_and_count_mismatch_align_lifts() {
        // Frame 0: one horizontal line.
        // Frame 1: vertical line first, then the matching horizontal line second.
        let d = Drawing::from_svg(
            "extra".into(),
            &svg(r#"<g><path d="M0 50 H100" stroke="black"/></g>
                   <g><path d="M50 0 V100" stroke="black"/><path d="M0 50 H100" stroke="black"/></g>"#),
        )
        .unwrap();
        // Horizontal line gets 2/3 of the phase budget (weight 10 vs 5) and stays put.
        assert!(close(d.trace_blended(0.0, 0.5), [-5.0, 0.0]));
        assert!(close(d.trace_blended(1.0 / 3.0, 0.5), [0.0, 0.0]));
        // Vertical line grows from the intersection [0, 0] to half-height [-2.5, +2.5].
        let mut min_y = f32::INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        for i in 0..512 {
            let p = d.trace_blended(i as f32 / 512.0, 0.5);
            // Every blended point stays on one of the two axes — no smeared diagonal bridge.
            assert!(
                p[0].abs() < 0.05 || p[1].abs() < 0.05,
                "stray bridge point during multi-stroke morph: {p:?}"
            );
            min_y = min_y.min(p[1]);
            max_y = max_y.max(p[1]);
        }
        assert!((min_y - (-2.5)).abs() < 0.1, "min_y={min_y}");
        assert!((max_y - 2.5).abs() < 0.1, "max_y={max_y}");
    }

    #[test]
    fn shared_shapes_stay_stationary_during_morph() {
        let d = Drawing::from_svg(
            "shared".into(),
            &svg(r#"<g><path d="M0 100 H20" stroke="black"/></g>
                   <g><path d="M0 100 H100" stroke="black"/></g>
                   <path d="M0 0 H100" stroke="black"/>"#),
        )
        .unwrap();
        // Shared line is at y = +5 across all morph positions on the tail of the phase.
        let p0 = d.trace_blended(0.85, 0.0);
        let p_mid = d.trace_blended(0.85, 0.5);
        let p1 = d.trace_blended(0.85, 1.0);
        assert!(
            close(p0, p_mid) && close(p_mid, p1),
            "{p0:?} {p_mid:?} {p1:?}"
        );
        assert!((p_mid[1] - 5.0).abs() < 0.01, "{p_mid:?}");
    }

    #[test]
    fn blank_frame_morphs_smoothly_from_center() {
        let d = Drawing::from_svg(
            "from-blank".into(),
            &svg(r#"<g></g><g><path d="M0 50 H100" stroke="black"/></g>"#),
        )
        .unwrap();
        assert!(close(d.trace_blended(0.0, 0.0), [0.0, 0.0]));
        assert!(close(d.trace_blended(0.0, 0.5), [-2.5, 0.0]));
        assert!(close(d.trace_blended(1.0 - 1e-4, 0.5), [2.5, 0.0]));
        assert!(close(d.trace_blended(0.0, 1.0), [-5.0, 0.0]));
    }

    #[test]
    fn single_frame_drawing_blends_without_error() {
        let d = Drawing::from_svg(
            "one".into(),
            &svg(r#"<path d="M10 10 H90 V90 H10 Z" stroke="black" fill="none"/>"#),
        )
        .unwrap();
        assert!(close(d.trace_blended(0.25, 1.3), d.trace(0.25, 0)));
    }

    #[test]
    fn multi_frame_closed_loops_stay_continuous_across_all_boundaries() {
        let shapes = include_str!("../../../assets/builtin/drawings/shapes.svg");
        let d = Drawing::from_svg("shapes.svg".into(), shapes).unwrap();
        for boundary in [1.0, 2.0, 3.0, 4.0] {
            for i in 0..32 {
                let phase = i as f32 / 32.0;
                let before = d.trace_blended(phase, boundary - 1e-4);
                let after = d.trace_blended(phase, boundary + 1e-4);
                assert!(
                    distance(&before, &after) < 0.02,
                    "discontinuity at boundary {boundary} phase {phase}: {before:?} -> {after:?}"
                );
            }
        }
    }

    #[test]
    fn a_drawing_reference_traces_once_connected() {
        let mut d: Drawing =
            serde_json::from_value(serde_json::json!({ "path": "/sq.svg", "mtime": 1.0 })).unwrap();
        assert_eq!(d.trace(0.25, 0), [0.0, 0.0]);
        assert_eq!(d.trace_blended(0.25, 0.5), [0.0, 0.0]);
        let mut patch = Patch::new();
        let table =
            DrawingTable::from_svg(&svg(r#"<path d="M10 10 H90 V90 H10 Z" stroke="black"/>"#))
                .unwrap();
        patch.drawing_data.insert("/sq.svg".into(), Arc::new(table));
        d.connect(&patch);
        assert!(close(d.trace(0.25, 0), [4.0, 4.0]));
    }

    #[test]
    fn frames_only_table_skips_morphs_and_traces_identically() {
        let shapes = include_str!("../../../assets/builtin/drawings/shapes.svg");
        let full = DrawingTable::from_svg(shapes).unwrap();
        let frames_only = DrawingTable::from_svg_with_morphs(shapes, false).unwrap();
        assert!(full.has_morphs());
        assert!(!frames_only.has_morphs());
        for frame in 0..4 {
            for i in 0..32 {
                let phase = i as f32 / 32.0;
                assert_eq!(full.trace(phase, frame), frames_only.trace(phase, frame));
            }
        }
    }

    #[test]
    fn spatial_greedy_matching_aligns_over_hungarian_threshold() {
        // 140 strokes per frame exceeds MAX_HUNGARIAN_STROKES (128), exercising
        // the spatial-grid greedy matcher and AABB-pruned unmatched anchors.
        use std::fmt::Write;
        let mut frame0 = String::new();
        let mut frame1 = String::new();
        let mut frame1_strokes = Vec::new();
        for i in 0..140 {
            let x = (i % 14) as f32 * 10.0;
            let y = (i / 14) as f32 * 10.0;
            let _ = write!(frame0, r#"<path d="M{x} {y} h6" stroke="black"/>"#);
            frame1_strokes.push(format!(
                r#"<path d="M{} {} h6" stroke="black"/>"#,
                x + 0.5,
                y + 0.5
            ));
        }
        // Reverse stroke order on frame 1 so the spatial matcher must actually
        // pair each stroke with its shifted neighbor, plus 4 extra strokes.
        for s in frame1_strokes.into_iter().rev() {
            frame1.push_str(&s);
        }
        for k in 0..4 {
            let y = 150.0 + k as f32 * 5.0;
            let _ = write!(frame1, r#"<path d="M0 {y} h6" stroke="black"/>"#);
        }
        let d = Drawing::from_svg(
            "many".into(),
            &format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><g>{frame0}</g><g>{frame1}</g></svg>"#
            ),
        )
        .unwrap();
        // Every matched stroke only shifts by (0.5, 0.5) in 200×200 (0.025 V),
        // so mid-morph points on the first stroke stay right near its start.
        let p0 = d.trace_blended(0.0, 0.0);
        let p_mid = d.trace_blended(0.0, 0.5);
        assert!(
            distance(&p0, &p_mid) < 0.1,
            "border stroke mismatched across frames: {p0:?} -> {p_mid:?}"
        );
        for i in 0..64 {
            let p = d.trace_blended(i as f32 / 64.0, 0.5);
            assert!(p[0].is_finite() && p[1].is_finite(), "{p:?}");
            assert!(p[0].abs() <= 5.01 && p[1].abs() <= 5.01, "{p:?}");
        }
    }

    #[test]
    fn empty_and_duplicate_frame_ids_are_rewritten_cleanly() {
        let d = Drawing::from_svg(
            "ids".into(),
            &svg(r#"<g id=""><path d="M0 50 H100" stroke="black"/></g>
                   <g id="dup"><path d="M50 100 V0" stroke="black"/></g>
                   <g id="dup"><path d="M0 0 H100" stroke="black"/></g>"#),
        )
        .unwrap();
        assert!(close(d.trace(0.25, 0), ACROSS));
        assert!(close(d.trace(0.25, 1), UP));
        assert!(close(d.trace(0.25, 2), [-2.5, 5.0]));
    }

    #[test]
    fn preserve_aspect_ratio_slice_and_alignment_fit_viewbox_cleanly() {
        let sliced = Drawing::from_svg(
            "slice".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="400" height="400" preserveAspectRatio="xMidYMid slice">
                <path d="M0 0 H640 V360 H0 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        let half_y = 5.0 / (640.0 / 360.0);
        assert!(close(sliced.trace(0.0, 0), [-5.0, half_y]));
        assert!(close(sliced.trace(0.5, 0), [5.0, -half_y]));

        let min_aligned = Drawing::from_svg(
            "xmin".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="400" height="400" preserveAspectRatio="xMinYMin meet">
                <path d="M0 0 H640 V360 H0 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        assert!(close(min_aligned.trace(0.0, 0), [-5.0, half_y]));
        assert!(close(min_aligned.trace(0.5, 0), [5.0, -half_y]));
    }

    #[test]
    fn hidden_and_zero_length_paths_are_ignored() {
        let d = Drawing::from_svg(
            "vis".into(),
            &svg(
                r#"<rect x="0" y="0" width="100" height="100" fill="none" stroke="none"/>
                   <path d="M10 10 Z" stroke="black"/>
                   <path d="M0 50 H100" stroke="black"/>
                   <path d="M50 0 V100" stroke="black" visibility="hidden"/>"#,
            ),
        )
        .unwrap();
        assert!(close(d.trace(0.25, 0), ACROSS));
        assert!(close(d.trace(0.75, 0), [2.5, 0.0]));
    }

    #[test]
    fn frames_only_table_steps_frames_when_trace_blended_is_called() {
        let table = DrawingTable::from_svg_with_morphs(
            &svg(r#"<g><path d="M0 50 H100" stroke="black"/></g>
                   <g><path d="M50 100 V0" stroke="black"/></g>"#),
            false,
        )
        .unwrap();
        assert!(close(table.trace_blended(0.25, 0.4), ACROSS));
        assert!(close(table.trace_blended(0.25, 1.4), UP));
    }
}
