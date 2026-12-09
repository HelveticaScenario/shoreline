//! `Drawing`, the module param naming an SVG file and holding its table.

use std::borrow::Cow;
use std::result::Result as StdResult;
use std::sync::Arc;

use deserr::{DeserializeError, ErrorKind, IntoValue, Map, ValuePointerRef};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::DrawingTable;
use crate::patch::Patch;
use crate::types::{CableSource, Connect, LaneExpansion, PreviousIds};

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
            .field("frames", &self.table.as_ref().map(|t| t.frame_count()))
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
    use std::sync::Arc;

    use super::super::test_support::{close, svg};
    use super::super::{Drawing, DrawingTable};
    use crate::patch::Patch;
    use crate::types::Connect;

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
}
