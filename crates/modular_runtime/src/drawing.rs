//! `Drawing` — a line drawing read from an SVG file, flattened into a table a
//! phase can trace.

use std::borrow::Cow;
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

/// Line segments each curve of the drawing is flattened into.
const CURVE_STEPS: usize = 32;

/// Half the side of the square a drawing is fitted into, in volts.
const DRAWING_HALF_SPAN: f32 = 5.0;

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

/// Maps a point of the SVG onto the ±5 V square every frame shares.
struct Fit {
    center: [f32; 2],
    scale: f32,
}

impl Fit {
    /// The fit of every stroke of every frame, or `None` if they cover no area.
    fn of(frames: &[Vec<Stroke>]) -> Option<Self> {
        let (mut min, mut max) = ([f32::INFINITY; 2], [f32::NEG_INFINITY; 2]);
        for p in frames.iter().flatten().flatten() {
            for axis in 0..2 {
                min[axis] = min[axis].min(p[axis]);
                max[axis] = max[axis].max(p[axis]);
            }
        }
        let extent = (max[0] - min[0]).max(max[1] - min[1]);
        (extent.is_finite() && extent > 0.0).then(|| Self {
            center: [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5],
            scale: 2.0 * DRAWING_HALF_SPAN / extent,
        })
    }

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

    fn from_strokes(strokes: &[Stroke], fit: &Fit) -> Self {
        // Cumulative length at the end of each stroke; jumps between strokes
        // take no length, so the pen spends no time on them.
        let mut total = 0.0f64;
        for stroke in strokes {
            for w in stroke.windows(2) {
                total += f64::from(distance(&w[0], &w[1]));
            }
        }
        if total <= 0.0 {
            return Self::blank();
        }

        let mut points = Vec::with_capacity(DRAWING_TABLE_LEN);
        let mut stroke_of = Vec::with_capacity(DRAWING_TABLE_LEN);
        let (mut stroke, mut seg, mut seg_start) = (0usize, 0usize, 0.0f64);
        for k in 0..DRAWING_TABLE_LEN {
            let target = total * k as f64 / DRAWING_TABLE_LEN as f64;
            loop {
                let s = &strokes[stroke];
                let seg_len = f64::from(distance(&s[seg], &s[seg + 1]));
                if target <= seg_start + seg_len
                    || stroke + 1 == strokes.len() && seg + 2 == s.len()
                {
                    let t = if seg_len > 0.0 {
                        ((target - seg_start) / seg_len).clamp(0.0, 1.0) as f32
                    } else {
                        0.0
                    };
                    let (a, b) = (fit.apply(&s[seg]), fit.apply(&s[seg + 1]));
                    points.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
                    stroke_of.push(stroke);
                    break;
                }
                seg_start += seg_len;
                seg += 1;
                if seg + 1 == s.len() {
                    seg = 0;
                    stroke += 1;
                }
            }
        }

        let first = fit.apply(&strokes[0][0]);
        let last = fit.apply(
            strokes[strokes.len() - 1]
                .last()
                .expect("strokes hold 2+ points"),
        );
        let closed = distance(&first, &last) <= 1e-4;
        let lifts = (0..DRAWING_TABLE_LEN)
            .map(|i| match stroke_of.get(i + 1) {
                Some(&next) => next != stroke_of[i],
                None => !closed,
            })
            .collect();
        Self {
            points: points.into_boxed_slice(),
            lifts,
        }
    }
}

/// A drawing's frames, each traced as its own table, pairwise morph tables
/// between neighbouring frames, and the rate they play at.
#[derive(Debug)]
pub struct DrawingTable {
    frames: Box<[Frame]>,
    morphs: Box<[MorphPair]>,
    fps: f32,
}

impl DrawingTable {
    /// Parses `svg` and traces every visible shape in document order, each
    /// stroke followed by the next with the pen lifted between them. With two
    /// or more top-level groups, each one is a frame, and shapes outside them
    /// are drawn in every frame.
    pub fn from_svg(svg: &str) -> StdResult<Self, String> {
        let unreadable = |e: &dyn std::fmt::Display| format!("not a readable SVG drawing: {e}");
        let marked = mark_frames(svg).map_err(|e| unreadable(&e))?;
        let tree = usvg::Tree::from_str(&marked.svg, &usvg::Options::default())
            .map_err(|e| unreadable(&e))?;
        let mut shared = Vec::new();
        let mut own = vec![None; marked.ids.len()];
        collect_strokes(tree.root(), &marked.ids, None, &mut shared, &mut own);
        shared.retain(|s| s.len() > 1);
        let mut own_frames: Vec<Vec<Stroke>> = own
            .into_iter()
            .map(|f| {
                let mut strokes = f.unwrap_or_default();
                strokes.retain(|s| s.len() > 1);
                strokes
            })
            .collect();
        if own_frames.is_empty() {
            own_frames.push(Vec::new());
        }
        let combined: Vec<Vec<Stroke>> = own_frames
            .iter()
            .map(|f| f.iter().chain(shared.iter()).cloned().collect())
            .collect();
        let (frames, morphs) = match Fit::of(&combined) {
            Some(fit) => (
                combined
                    .iter()
                    .map(|f| Frame::from_strokes(f, &fit))
                    .collect(),
                morph::build_morph_pairs(&own_frames, &shared, &fit),
            ),
            None => (Box::default(), Box::default()),
        };
        Ok(Self {
            frames,
            morphs,
            fps: marked.fps,
        })
    }

    /// Continuous frame position `seconds` into the drawing, before wrapping.
    fn frame_pos(&self, seconds: f32) -> f64 {
        let pos = f64::from(seconds) * f64::from(self.fps);
        if pos.is_finite() { pos } else { 0.0 }
    }

    /// The pen position at `phase`, which wraps into 0–1, on frame `frame`,
    /// which wraps both ways around the drawing's frames.
    #[inline]
    fn trace(&self, phase: f32, frame: i64) -> [f32; 2] {
        let count = self.frames.len();
        if count == 0 {
            return [0.0, 0.0];
        }
        let f = &self.frames[frame.rem_euclid(count as i64) as usize];
        let wrapped = phase - phase.floor();
        let pos = if wrapped.is_finite() {
            wrapped * DRAWING_TABLE_LEN as f32
        } else {
            0.0
        };
        let i = (pos as usize).min(DRAWING_TABLE_LEN - 1);
        let a = f.points[i];
        if f.lifts[i] {
            return a;
        }
        let b = f.points[(i + 1) % DRAWING_TABLE_LEN];
        let t = pos - i as f32;
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }

    /// The pen position at `phase`, blending smoothly across adjacent frames at
    /// continuous position `frame_pos` (wrapping both ways).
    #[inline]
    fn trace_blended(&self, phase: f32, frame_pos: f64) -> [f32; 2] {
        let count = self.morphs.len();
        if count == 0 {
            return self.trace(phase, 0);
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

/// An SVG's text with every top-level group carrying an id, the parsed
/// drawing's way to tell its frames apart.
struct MarkedFrames<'a> {
    svg: Cow<'a, str>,
    /// The frames' ids in document order; none for a single-frame drawing.
    ids: Vec<String>,
    fps: f32,
}

/// Prefix of the ids given to top-level groups that have none.
const FRAME_ID_PREFIX: &str = "shoreline-frame-";

/// Marks the frames of `svg`, read from its top-level groups and the root's
/// `data-fps`. A drawing with fewer than two top-level groups is one frame.
fn mark_frames(svg: &str) -> StdResult<MarkedFrames<'_>, roxmltree::Error> {
    let doc = roxmltree::Document::parse_with_options(
        svg,
        roxmltree::ParsingOptions {
            allow_dtd: true,
            ..Default::default()
        },
    )?;
    let root = doc.root_element();
    let fps = root
        .attribute("data-fps")
        .and_then(|v| v.trim().parse::<f32>().ok())
        .filter(|fps| fps.is_finite() && *fps > 0.0)
        .unwrap_or(DEFAULT_FPS);
    let groups: Vec<_> = root
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "g")
        .collect();
    if groups.len() < 2 {
        return Ok(MarkedFrames {
            svg: Cow::Borrowed(svg),
            ids: Vec::new(),
            fps,
        });
    }
    let mut marked = String::with_capacity(svg.len() + groups.len() * 32);
    let mut copied = 0;
    let mut ids = Vec::with_capacity(groups.len());
    for (i, group) in groups.iter().enumerate() {
        if let Some(id) = group.attribute("id").filter(|id| !id.is_empty()) {
            ids.push(id.to_string());
            continue;
        }
        let id = format!("{FRAME_ID_PREFIX}{i}");
        // After the tag name: `<` plus the name as written, prefix included.
        let start = group.range().start;
        let name_end = svg[start + 1..]
            .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
            .map_or(svg.len(), |n| start + 1 + n);
        marked.push_str(&svg[copied..name_end]);
        marked.push_str(&format!(r#" id="{id}""#));
        copied = name_end;
        ids.push(id);
    }
    marked.push_str(&svg[copied..]);
    Ok(MarkedFrames {
        svg: Cow::Owned(marked),
        ids,
        fps,
    })
}

fn distance(a: &[f32; 2], b: &[f32; 2]) -> f32 {
    (b[0] - a[0]).hypot(b[1] - a[1])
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
    for i in 1..=CURVE_STEPS {
        let t = i as f32 / CURVE_STEPS as f32;
        let u = 1.0 - t;
        stroke.push(std::array::from_fn(|k| {
            u * u * u * p0[k] + 3.0 * u * u * t * c1[k] + 3.0 * u * t * t * c2[k] + t * t * t * p[k]
        }));
    }
}

/// Sorts every stroke under `group` into the frame whose top-level group
/// holds it, or into `shared` when no frame does.
fn collect_strokes(
    group: &usvg::Group,
    frame_ids: &[String],
    frame: Option<usize>,
    shared: &mut Vec<Stroke>,
    own: &mut [Option<Vec<Stroke>>],
) {
    for node in group.children() {
        match node {
            usvg::Node::Group(g) => {
                let frame = frame.or_else(|| frame_ids.iter().position(|id| id == g.id()));
                if let Some(f) = frame {
                    own[f].get_or_insert_with(Vec::new);
                }
                collect_strokes(g, frame_ids, frame, shared, own);
            }
            usvg::Node::Path(path) => {
                let strokes = match frame {
                    Some(f) => own[f].get_or_insert_with(Vec::new),
                    None => &mut *shared,
                };
                flatten_path(path, strokes);
            }
            usvg::Node::Image(_) | usvg::Node::Text(_) => {}
        }
    }
}

fn flatten_path(path: &usvg::Path, strokes: &mut Vec<Stroke>) {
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
                if current.len() > 1 {
                    strokes.push(std::mem::take(&mut current));
                }
                current.clear();
                start = map(p);
                current.push(start);
            }
            PathSegment::LineTo(p) => current.push(map(p)),
            PathSegment::QuadTo(c, p) => {
                let p0 = *current.last().unwrap_or(&start);
                let (c, p) = (map(c), map(p));
                for i in 1..=CURVE_STEPS {
                    let t = i as f32 / CURVE_STEPS as f32;
                    let u = 1.0 - t;
                    current.push(std::array::from_fn(|k| {
                        u * u * p0[k] + 2.0 * u * t * c[k] + t * t * p[k]
                    }));
                }
            }
            PathSegment::CubicTo(c1, c2, p) => {
                let p0 = *current.last().unwrap_or(&start);
                flatten_cubic(&mut current, p0, map(c1), map(c2), map(p));
            }
            PathSegment::Close => current.push(start),
        }
    }
    if current.len() > 1 {
        strokes.push(current);
    }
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
    pub fn from_svg(path: String, svg: &str) -> StdResult<Self, String> {
        Ok(Self {
            path,
            mtime: None,
            table: Some(Arc::new(DrawingTable::from_svg(svg)?)),
        })
    }

    pub fn path(&self) -> &str {
        &self.path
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
    fn a_square_fits_five_volts_with_y_up() {
        let d = Drawing::from_svg(
            "sq".into(),
            &svg(r#"<path d="M10 10 H90 V90 H10 Z" stroke="black" fill="none"/>"#),
        )
        .unwrap();
        assert!(close(d.trace(0.0, 0), [-5.0, 5.0]));
        assert!(close(d.trace(0.25, 0), [5.0, 5.0]));
        assert!(close(d.trace(0.5, 0), [5.0, -5.0]));
        assert!(close(d.trace(0.75, 0), [-5.0, -5.0]));
        assert!(close(d.trace(1.0, 0), d.trace(0.0, 0)));
        assert!(close(d.trace(-0.75, 0), d.trace(0.25, 0)));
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
            assert!((p[0].hypot(p[1]) - 5.0).abs() < 0.02, "{p:?}");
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
                (on_perimeter - 5.0).abs() < 0.05,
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
        assert!(close(d.trace(0.25, 0), [5.0, 5.0]));
    }
}
