//! Reading an SVG document: its frame groups, frame rate and `viewBox`.

use std::collections::HashSet;
use std::result::Result as StdResult;

use super::fit::{AspectRule, parse_preserve_aspect_ratio};

/// Frames a second when the root gives no `data-fps`, so frames drawn by
/// hand as layers count in seconds.
const DEFAULT_FPS: f32 = 1.0;

/// Prefix of the ids given to top-level groups that have none.
const FRAME_ID_PREFIX: &str = "shoreline-frame-";

pub(super) struct ParsedSvg {
    pub(super) tree: usvg::Tree,
    pub(super) frame_ids: Vec<String>,
    pub(super) fps: f32,
    /// `(width, height)` of the root's `viewBox` when valid.
    pub(super) view_box: Option<[f32; 2]>,
    /// Root `preserveAspectRatio` rule governing how `usvg` mapped `viewBox`
    /// into `tree.size()`.
    pub(super) aspect_rule: AspectRule,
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

fn unreadable(e: &dyn std::fmt::Display) -> String {
    format!("not a readable SVG drawing: {e}")
}

/// Parses `svg` into a [`usvg::Tree`], identifying top-level `<g>` frame groups,
/// the root's `data-fps`, and any valid `viewBox`. Reuses the `roxmltree`
/// document directly when every frame group already carries a unique non-empty id.
pub(super) fn parse_svg_tree(svg: &str) -> StdResult<ParsedSvg, String> {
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

    let mut seen_frame_ids = HashSet::with_capacity(groups.len());
    let needs_rewrite = groups.len() >= 2
        && groups.iter().any(|g| {
            g.attribute("id")
                .filter(|id| !id.is_empty())
                .is_none_or(|id| !seen_frame_ids.insert(id))
        });
    let (tree, frame_ids) = if needs_rewrite {
        let (marked, frame_ids) = mark_frame_ids(svg, &doc, &groups)?;
        // Drop `doc` before `usvg` builds its own tree to keep peak memory lower.
        drop(doc);
        let tree =
            usvg::Tree::from_str(&marked, &usvg::Options::default()).map_err(|e| unreadable(&e))?;
        (tree, frame_ids)
    } else {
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
        (tree, frame_ids)
    };
    Ok(ParsedSvg {
        tree,
        frame_ids,
        fps,
        view_box,
        aspect_rule,
    })
}

/// `svg` with a unique id on every frame group in `groups` whose id is
/// missing, empty or taken by an earlier group, and every group's frame id.
fn mark_frame_ids(
    svg: &str,
    doc: &roxmltree::Document<'_>,
    groups: &[roxmltree::Node<'_, '_>],
) -> StdResult<(String, Vec<String>), String> {
    // Reserve every existing non-empty id in the document so generated frame
    // ids never collide with any element.
    let used_ids: HashSet<&str> = doc
        .descendants()
        .filter_map(|n| n.attribute("id").filter(|id| !id.is_empty()))
        .collect();
    let mut claimed_frame_ids: HashSet<&str> = HashSet::with_capacity(groups.len());
    let mut next_gen = 0usize;
    let mut marked = String::with_capacity(svg.len() + groups.len() * 32);
    let mut copied = 0;
    let mut frame_ids = Vec::with_capacity(groups.len());
    for group in groups {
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
    Ok((marked, frame_ids))
}

#[cfg(test)]
mod tests {
    use super::super::Drawing;
    use super::super::test_support::{ACROSS, UP, close, cross_frames, svg};

    #[test]
    fn text_that_is_not_svg_is_an_error() {
        assert!(Drawing::from_svg("bad".into(), "hello").is_err());
    }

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
}
