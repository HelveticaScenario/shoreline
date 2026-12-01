//! The trace tool's engine: traces a picture into one line drawing with
//! vtracer and writes it as an SVG that `$svg` draws on `$scopeXY`.
//!
//! Tracing runs on the libuv pool, never on the JS thread. A session keeps
//! vtracer's segmentation between renders, so moving a curve control does not
//! re-cluster the picture, and a new render cancels the one still running.

mod strokes;

use std::sync::Arc;
use std::time::Instant;

use modular_core::drawing::Drawing;
use napi::bindgen_prelude::{AsyncTask, Float32Array, Uint8Array};
use napi::{Env, Error, Result, Task};
use napi_derive::napi;
use parking_lot::Mutex;
use vtracer::{CancelToken, Clustering, ColorImage, Config, FitMode, Hierarchical, Session};

/// Points in the preview of a drawing.
const PREVIEW_POINTS: usize = 4096;

/// `$svg` fits a drawing to ±5 V.
const SVG_HALF_SPAN: f32 = 5.0;

/// How far a stroke may move between video frames and still take its place
/// in the pen's route, as a share of the picture's longer side.
const FOLLOW_REACH: f32 = 0.05;

/// How the picture is split into the regions whose outlines are drawn.
#[napi(string_enum = "lowercase")]
pub enum TraceRegions {
    /// Dark against light at a brightness threshold.
    Lines,
    /// Areas of similar brightness grown by watershed.
    Regions,
    /// Areas of similar colour.
    Colours,
}

/// How each outline is fitted.
#[napi(string_enum = "lowercase")]
pub enum TraceCurves {
    Pixel,
    Polygon,
    Spline,
}

#[napi(object)]
pub struct TraceOptions {
    pub regions: TraceRegions,
    /// Lines: pixels darker than this (0–255) are drawn.
    pub threshold: u8,
    /// Lines: compare each pixel with its neighbourhood instead of `threshold`.
    pub adaptive: bool,
    /// Lines, adaptive: the neighbourhood's side in pixels; 0 picks one.
    pub adaptive_window: u32,
    /// Lines, adaptive: how far below the neighbourhood's mean, in percent.
    pub adaptive_sensitivity: f64,
    /// Regions: higher keeps more regions.
    pub detail: u32,
    /// Colours: significant bits per channel, 1–8.
    pub colour_precision: i32,
    /// Colours: the colour step between gradient layers.
    pub layer_difference: i32,
    /// Regions smaller than this side, in pixels, are dropped.
    pub speckle: u32,
    pub curves: TraceCurves,
    /// Spline: bends sharper than this, in degrees, stay corners.
    pub corner_threshold: i32,
    /// Spline: the shortest segment, in pixels.
    pub length_threshold: f64,
    /// Spline: turns past this, in degrees, split a curve.
    pub splice_threshold: i32,
    /// Spline: refits runs of curves within this many pixels; off when unset.
    pub simplify: Option<f64>,
    /// Strokes shorter than this, in pixels, are dropped.
    pub min_stroke_length: f64,
    /// Keeps only this many of the longest strokes; all when unset.
    pub max_strokes: Option<u32>,
    /// The route a video frame's pen follows: the `entries` of the frame
    /// before, so the pen keeps its path from frame to frame. Unset, the pen
    /// starts at the top left and visits the nearest stroke each time.
    pub follow: Option<Vec<f64>>,
}

impl TraceOptions {
    fn config(&self) -> Config {
        Config {
            clustering: match self.regions {
                TraceRegions::Lines => Clustering::Binary,
                TraceRegions::Regions => Clustering::Watershed,
                TraceRegions::Colours => Clustering::ColorCluster,
            },
            // A scope cannot hide one shape behind another, so only the
            // visible part of each region is traced.
            hierarchical: Hierarchical::Cutout,
            filter_speckle: self.speckle as usize,
            color_precision: self.colour_precision.clamp(1, 8),
            layer_difference: self.layer_difference,
            mode: match self.curves {
                TraceCurves::Pixel => FitMode::Pixel,
                TraceCurves::Polygon => FitMode::Polygon,
                TraceCurves::Spline => FitMode::Spline,
            },
            corner_threshold: self.corner_threshold,
            length_threshold: self.length_threshold,
            splice_threshold: self.splice_threshold,
            simplify: self.simplify,
            path_precision: None,
            optimize: 0,
            binary_threshold: self.threshold,
            binary_adaptive: self.adaptive,
            binary_adaptive_window: self.adaptive_window,
            binary_adaptive_t: self.adaptive_sensitivity,
            watershed_detail: self.detail,
            ..Config::default()
        }
    }
}

#[napi(object)]
pub struct TraceResult {
    /// The drawing as an SVG, its strokes in the order the pen draws them.
    pub svg: String,
    /// The drawing's SVG path data alone, for a frame of a many-frame SVG.
    pub path_data: String,
    /// Where the pen enters each stroke, in pen order, x then y in picture
    /// pixels.
    pub entries: Vec<f64>,
    /// The drawing as `$svg` traces it, x then y fitted to ±1 with y up.
    pub points: Float32Array,
    /// The rectangle `$svg` fits to ±1, in picture pixels: left, top, right,
    /// bottom.
    pub fit_rect: Vec<f64>,
    pub strokes: u32,
    /// Length of the drawn lines, in picture pixels.
    pub drawn_length: f64,
    /// Length of the jumps between strokes, in picture pixels.
    pub jump_length: f64,
    pub elapsed_ms: f64,
}

pub struct Traced {
    svg: String,
    path_data: String,
    entries: Vec<f32>,
    points: Vec<f32>,
    fit_rect: [f32; 4],
    strokes: usize,
    drawn_length: f32,
    jump_length: f32,
    elapsed_ms: f64,
}

/// One picture being traced. Renders run one at a time; starting one cancels
/// the render before it.
#[napi]
pub struct TraceSession {
    session: Arc<Mutex<Session>>,
    width: u32,
    height: u32,
    current: Mutex<CancelToken>,
}

#[napi]
impl TraceSession {
    /// `rgba` holds `width × height` pixels, four bytes each.
    #[napi(constructor)]
    pub fn new(width: u32, height: u32, rgba: Uint8Array) -> Result<Self> {
        Ok(Self {
            session: Arc::new(Mutex::new(Session::new(color_image(width, height, &rgba)?))),
            width,
            height,
            current: Mutex::new(CancelToken::new()),
        })
    }

    /// Traces the picture with `options`. Rejects with `"cancelled"` when a
    /// later render or `cancel` supersedes it.
    #[napi(ts_return_type = "Promise<TraceResult>")]
    pub fn render(&self, options: TraceOptions) -> AsyncTask<RenderTask> {
        let cancel = CancelToken::new();
        std::mem::replace(&mut *self.current.lock(), cancel.clone()).cancel();
        AsyncTask::new(RenderTask {
            session: Arc::clone(&self.session),
            image: [self.width as f32, self.height as f32],
            options,
            cancel,
        })
    }

    #[napi]
    pub fn cancel(&self) {
        self.current.lock().cancel();
    }
}

/// `rgba`, `width × height` pixels of four bytes each, as vtracer's image.
fn color_image(width: u32, height: u32, rgba: &[u8]) -> Result<ColorImage> {
    let expected = width as usize * height as usize * 4;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err(Error::from_reason(format!(
            "a {width}×{height} picture needs {expected} bytes, got {}",
            rgba.len()
        )));
    }
    let mut image = ColorImage::new_w_h(width as usize, height as usize);
    image.pixels.copy_from_slice(rgba);
    Ok(image)
}

/// Traces one picture once, such as one frame of a video, with no session
/// kept for later renders.
#[napi(ts_return_type = "Promise<TraceResult>")]
pub(crate) fn trace_frame(
    width: u32,
    height: u32,
    rgba: Uint8Array,
    options: TraceOptions,
) -> Result<AsyncTask<RenderTask>> {
    Ok(AsyncTask::new(RenderTask {
        session: Arc::new(Mutex::new(Session::new(color_image(width, height, &rgba)?))),
        image: [width as f32, height as f32],
        options,
        cancel: CancelToken::new(),
    }))
}

#[napi(object)]
pub(crate) struct FramesPreview {
    /// Each frame as `$svg` traces it, x then y fitted to ±1 with y up.
    pub frames: Vec<Float32Array>,
}

/// Reads `svg` the way `$svg` does and traces each of its first `frames`
/// frames, for previewing a many-frame drawing.
// Only JavaScript calls it, and napi registers nothing in tests. An
// `expect` would also land on the item napi generates, where it is unmet.
#[cfg_attr(test, allow(dead_code))]
#[napi(ts_return_type = "Promise<FramesPreview>")]
pub(crate) fn preview_frames(svg: String, frames: u32) -> AsyncTask<PreviewTask> {
    AsyncTask::new(PreviewTask { svg, frames })
}

pub(crate) struct PreviewTask {
    svg: String,
    frames: u32,
}

impl Task for PreviewTask {
    type Output = Vec<Vec<f32>>;
    type JsValue = FramesPreview;

    fn compute(&mut self) -> Result<Self::Output> {
        let drawing = Drawing::from_svg(String::new(), &self.svg).map_err(Error::from_reason)?;
        Ok((0..i64::from(self.frames))
            .map(|frame| trace_points(&drawing, frame))
            .collect())
    }

    fn resolve(&mut self, _env: Env, out: Self::Output) -> Result<Self::JsValue> {
        Ok(FramesPreview {
            frames: out.into_iter().map(Float32Array::new).collect(),
        })
    }
}

/// `PREVIEW_POINTS` points along `frame` of `drawing`, x then y fitted to ±1.
fn trace_points(drawing: &Drawing, frame: i64) -> Vec<f32> {
    (0..PREVIEW_POINTS)
        .flat_map(|k| {
            drawing
                .trace(k as f32 / PREVIEW_POINTS as f32, frame)
                .map(|v| v / SVG_HALF_SPAN)
        })
        .collect()
}

pub struct RenderTask {
    session: Arc<Mutex<Session>>,
    image: [f32; 2],
    options: TraceOptions,
    cancel: CancelToken,
}

impl Task for RenderTask {
    type Output = Traced;
    type JsValue = TraceResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let started = Instant::now();
        let doc = self
            .session
            .lock()
            .render_with_progress(&self.options.config(), &self.cancel, &mut |_| {})
            .map_err(|e| match e {
                vtracer::Error::Cancelled => Error::from_reason("cancelled"),
                other => Error::from_reason(other.to_string()),
            })?;
        trace_doc(&doc, self.image, &self.options, started)
    }

    fn resolve(&mut self, _env: Env, out: Self::Output) -> Result<Self::JsValue> {
        Ok(TraceResult {
            svg: out.svg,
            path_data: out.path_data,
            entries: out.entries.into_iter().map(f64::from).collect(),
            points: Float32Array::new(out.points),
            fit_rect: out.fit_rect.map(f64::from).to_vec(),
            strokes: out.strokes as u32,
            drawn_length: f64::from(out.drawn_length),
            jump_length: f64::from(out.jump_length),
            elapsed_ms: out.elapsed_ms,
        })
    }
}

fn trace_doc(
    doc: &vtracer::VectorDoc,
    image: [f32; 2],
    options: &TraceOptions,
    started: Instant,
) -> Result<Traced> {
    let kept = strokes::filter_strokes(
        strokes::doc_strokes(doc),
        options.min_stroke_length as f32,
        options.max_strokes.map(|n| n as usize),
    );
    let route: Vec<[f32; 2]> = options
        .follow
        .as_deref()
        .unwrap_or_default()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[x, y]| [x as f32, y as f32])
        .collect();
    let ordered = strokes::order_along(kept, &route, FOLLOW_REACH * image[0].max(image[1]));
    let path_data = strokes::path_data(&ordered);
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {} {}"><g><path d="{}" fill="none" stroke="black"/></g></svg>"#,
        image[0], image[1], path_data,
    );

    let flat: Vec<Vec<[f32; 2]>> = ordered.iter().map(strokes::Stroke::flatten).collect();
    let mut fit_rect = [
        f32::INFINITY,
        f32::INFINITY,
        f32::NEG_INFINITY,
        f32::NEG_INFINITY,
    ];
    for p in flat.iter().flatten() {
        fit_rect = [
            fit_rect[0].min(p[0]),
            fit_rect[1].min(p[1]),
            fit_rect[2].max(p[0]),
            fit_rect[3].max(p[1]),
        ];
    }
    let points = if ordered.is_empty() {
        fit_rect = [0.0, 0.0, image[0], image[1]];
        Vec::new()
    } else {
        // `$svg`'s own reading of the file, so the preview is what it draws.
        let drawing = Drawing::from_svg(String::new(), &svg).map_err(Error::from_reason)?;
        trace_points(&drawing, 0)
    };
    Ok(Traced {
        svg,
        path_data,
        entries: ordered.iter().flat_map(|s| s.start).collect(),
        points,
        fit_rect,
        strokes: ordered.len(),
        drawn_length: ordered.iter().map(strokes::Stroke::length).sum(),
        jump_length: strokes::jump_length(&ordered),
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options() -> TraceOptions {
        TraceOptions {
            regions: TraceRegions::Lines,
            threshold: 128,
            adaptive: false,
            adaptive_window: 0,
            adaptive_sensitivity: 15.0,
            detail: 128,
            colour_precision: 6,
            layer_difference: 16,
            speckle: 4,
            curves: TraceCurves::Spline,
            corner_threshold: 60,
            length_threshold: 4.0,
            splice_threshold: 45,
            simplify: None,
            min_stroke_length: 0.0,
            max_strokes: None,
            follow: None,
        }
    }

    /// A white picture with black filled discs of `radius` centred at `centres`.
    fn discs(side: usize, radius: f32, centres: &[[f32; 2]]) -> ColorImage {
        let mut image = ColorImage::new_w_h(side, side);
        for y in 0..side {
            for x in 0..side {
                let inside = centres
                    .iter()
                    .any(|c| (x as f32 + 0.5 - c[0]).hypot(y as f32 + 0.5 - c[1]) < radius);
                let v = if inside { 0 } else { 255 };
                image.set_pixel(x, y, &vtracer::Color::new(v, v, v));
            }
        }
        image
    }

    fn trace(image: ColorImage, options: &TraceOptions) -> Traced {
        let side = [image.width as f32, image.height as f32];
        let doc = Session::new(image).render(&options.config()).unwrap();
        trace_doc(&doc, side, options, Instant::now()).unwrap()
    }

    #[test]
    fn a_disc_traces_as_one_curved_circle() {
        let traced = trace(discs(200, 50.0, &[[100.0, 100.0]]), &options());
        assert_eq!(traced.strokes, 1);
        assert!(traced.svg.contains(" C "), "{}", traced.svg);
        assert_eq!(traced.points.len(), 2 * PREVIEW_POINTS);
        // `$svg` fits the drawing's own extent, so the circle fills ±1.
        for p in traced.points.as_chunks::<2>().0 {
            let r = p[0].hypot(p[1]);
            assert!((r - 1.0).abs() < 0.03, "{p:?} at radius {r}");
        }
        assert!(traced.jump_length < 1.0, "{}", traced.jump_length);
        let [left, top, right, bottom] = traced.fit_rect;
        assert!(
            (left - 50.0).abs() < 1.0 && (right - 150.0).abs() < 1.0,
            "{:?}",
            traced.fit_rect
        );
        assert!(
            (top - 50.0).abs() < 1.0 && (bottom - 150.0).abs() < 1.0,
            "{:?}",
            traced.fit_rect
        );
    }

    #[test]
    fn strokes_are_written_in_drawing_order() {
        let centres = [[150.0, 150.0], [40.0, 40.0], [100.0, 100.0]];
        let traced = trace(discs(200, 15.0, &centres), &options());
        assert_eq!(traced.strokes, 3);
        // The pen starts at the top left and moves to the nearest disc each time.
        let starts: Vec<f32> = traced
            .svg
            .split('M')
            .skip(1)
            .map(|sub| sub.split_whitespace().next().unwrap().parse().unwrap())
            .collect();
        assert!(
            starts[0] < 60.0 && starts[1] < 120.0 && starts[2] > 120.0,
            "{starts:?}"
        );
    }

    #[test]
    fn a_blank_picture_is_an_empty_drawing() {
        let traced = trace(discs(64, 0.0, &[]), &options());
        assert_eq!(traced.strokes, 0);
        assert!(traced.points.is_empty());
        assert!(Drawing::from_svg(String::new(), &traced.svg).is_ok());
    }

    #[test]
    fn a_new_render_cancels_the_last() {
        let token = CancelToken::new();
        let session = TraceSession {
            session: Arc::new(Mutex::new(Session::new(discs(64, 10.0, &[[32.0, 32.0]])))),
            width: 64,
            height: 64,
            current: Mutex::new(token.clone()),
        };
        let _ = session.render(options());
        assert!(token.is_cancelled());
    }

    #[test]
    fn the_pen_follows_the_route_it_is_given() {
        let centres = [[40.0, 40.0], [160.0, 160.0]];
        let traced = trace(
            discs(200, 15.0, &centres),
            &TraceOptions {
                follow: Some(vec![200.0, 200.0, 0.0, 0.0]),
                ..options()
            },
        );
        let [x0, y0, x1, y1] = traced.entries[..] else {
            panic!("two discs traced: {:?}", traced.entries);
        };
        assert!(x0 > 120.0 && y0 > 120.0, "{:?}", traced.entries);
        assert!(x1 < 80.0 && y1 < 80.0, "{:?}", traced.entries);
        assert!(traced.svg.contains(&traced.path_data));
    }

    #[test]
    fn a_many_frame_drawing_previews_each_frame() {
        let frame = |d: &str| format!(r#"<g><path d="{d}" fill="none" stroke="black"/></g>"#);
        let svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" data-fps="12">{}{}</svg>"#,
            frame("M 0 0 L 10 0"),
            frame("M 0 10 L 10 10"),
        );
        let preview = PreviewTask { svg, frames: 2 }.compute().unwrap();
        assert_eq!(preview.len(), 2);
        // Both frames share one fit: the first is the top edge, the second the bottom.
        assert!((preview[0][1] - 1.0).abs() < 1e-3, "{}", preview[0][1]);
        assert!((preview[1][1] + 1.0).abs() < 1e-3, "{}", preview[1][1]);
    }

    #[test]
    fn a_frame_with_the_wrong_pixel_count_is_refused() {
        assert!(trace_frame(2, 2, Uint8Array::new(vec![0; 15]), options()).is_err());
        assert!(trace_frame(2, 2, Uint8Array::new(vec![0; 16]), options()).is_ok());
    }
}
