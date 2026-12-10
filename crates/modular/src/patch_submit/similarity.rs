//! Pairs the modules of a new patch with those of the patch playing, so the
//! engine carries each paired module's runtime state (phases, envelopes,
//! buffers) into the new patch under the new patch's id.
//!
//! Modules of one type are paired by an optimal assignment over a similarity
//! score that weighs their params against the modules their outputs feed. A
//! pairing must clear `match_threshold` and beat the next-best candidate by
//! `ambiguity_margin`, so a module is only carried over when the pairing is
//! clear; an unpaired module starts fresh.

use std::collections::{HashMap, HashSet};

use modular_core::types::{ModuleSpec, PatchGraph};
use serde_json::Value;

use pathfinding::prelude::{Matrix, kuhn_munkres};

/// Module ids the engine owns, which always pair with themselves.
const RESERVED_MODULE_IDS: [&str; 4] =
    ["ROOT_OUTPUT", "ROOT_CLOCK", "ROOT_INPUT", "HIDDEN_AUDIO_IN"];

fn is_reserved(id: &str) -> bool {
    RESERVED_MODULE_IDS.contains(&id)
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct ReconcileOptions {
    pub match_threshold: f64,
    pub ambiguity_margin: f64,
    pub debug_log: bool,
}

impl Default for ReconcileOptions {
    fn default() -> Self {
        Self {
            match_threshold: 0.65,
            ambiguity_margin: 0.05,
            debug_log: false,
        }
    }
}

/// An id the DSL generated (`${moduleType}-${counter}`) shifts whenever a
/// module is added above it, so it carries no identity across edits.
fn is_likely_implicit_id(id: &str, module_type: &str) -> bool {
    id.strip_prefix(module_type)
        .and_then(|rest| rest.strip_prefix('-'))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn is_explicit_id(module: &ModuleSpec) -> bool {
    if let Some(flag) = module.id_is_explicit {
        return flag;
    }
    is_reserved(&module.id) || !is_likely_implicit_id(&module.id, &module.module_type)
}

fn str_field<'a>(obj: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a str> {
    obj.get(key).and_then(Value::as_str)
}

/// The `(module, port)` a cable reads.
fn as_cable(value: &Value) -> Option<(&str, &str)> {
    let obj = value.as_object()?;
    if str_field(obj, "type")? != "cable" {
        return None;
    }
    Some((str_field(obj, "module")?, str_field(obj, "port")?))
}

struct BufferRef<'a> {
    module: &'a str,
    port: &'a str,
    lanes: Option<&'a Value>,
    frame_count: f64,
}

fn as_buffer_ref(value: &Value) -> Option<BufferRef<'_>> {
    let obj = value.as_object()?;
    if str_field(obj, "type")? != "buffer_ref" {
        return None;
    }
    Some(BufferRef {
        module: str_field(obj, "module")?,
        port: str_field(obj, "port")?,
        lanes: obj.get("lanes"),
        frame_count: obj.get("frameCount")?.as_f64()?,
    })
}

/// A number written so that equal values compare equal whether the graph
/// stored them as integers or floats.
fn number_key(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

fn value_key(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(v) => match v.as_f64() {
            Some(n) => number_key(n),
            None => v.to_string(),
        },
    }
}

/// Child path of `path`: `a.b` for an object key, `a[0]` for an index.
fn key_path(path: &str, key: &str) -> String {
    if path.is_empty() {
        key.to_string()
    } else {
        format!("{path}.{key}")
    }
}

fn index_path(path: &str, i: usize) -> String {
    format!("{path}[{i}]")
}

/// Calls `visit` on `value` and, while `visit` returns true, on every value
/// nested in it, with its path. Object keys are visited in sorted order.
fn walk_values(value: &Value, path: &str, visit: &mut impl FnMut(&Value, &str) -> bool) {
    if !visit(value, path) {
        return;
    }
    match value {
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                walk_values(item, &index_path(path, i), visit);
            }
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for key in keys {
                walk_values(&map[key], &key_path(path, key), visit);
            }
        }
        _ => {}
    }
}

/// One leaf of a module's params. Cable and buffer references hold the
/// upstream module's type, not its id, so they compare equal across a
/// renumbering.
#[derive(Clone, Debug, PartialEq)]
enum Feature {
    Number(f64),
    Bool(bool),
    String(String),
    Null,
    Cable(String),
    Buffer(String),
}

impl Feature {
    fn weight(&self) -> f64 {
        match self {
            Feature::Cable(_) | Feature::Buffer(_) => 2.0,
            _ => 1.0,
        }
    }
}

/// A module's params as leaf features keyed by path, in walk order.
#[derive(Default)]
struct Features {
    order: Vec<String>,
    by_key: HashMap<String, Feature>,
}

impl Features {
    fn set(&mut self, key: String, feature: Feature) {
        if self.by_key.insert(key.clone(), feature).is_none() {
            self.order.push(key);
        }
    }
}

fn extract_features(type_by_id: &HashMap<&str, &str>, params: &Value) -> Features {
    let upstream = |module: &str| type_by_id.get(module).copied().unwrap_or("unknown");
    let mut out = Features::default();
    walk_values(params, "", &mut |v, path| {
        let feature = if let Some((module, port)) = as_cable(v) {
            Feature::Cable(format!("{}:{port}", upstream(module)))
        } else if let Some(buf) = as_buffer_ref(v) {
            Feature::Buffer(format!(
                "{}:{}:{}:{}",
                upstream(buf.module),
                buf.port,
                value_key(buf.lanes),
                number_key(buf.frame_count)
            ))
        } else {
            match v {
                Value::Number(n) => Feature::Number(n.as_f64().unwrap_or(0.0)),
                Value::Bool(b) => Feature::Bool(*b),
                Value::String(s) => Feature::String(s.clone()),
                Value::Null => Feature::Null,
                Value::Array(_) | Value::Object(_) => return true,
            }
        };
        let key = if path.is_empty() { "$" } else { path };
        out.set(key.to_string(), feature);
        false
    });
    out
}

/// A multiset of tokens, one per input the module's outputs feed.
type Bag = HashMap<String, u32>;

/// Each module's downstream usage: `consumerType:paramPath:port` per cable
/// or buffer reference reading it.
fn downstream_usage(graph: &PatchGraph) -> HashMap<String, Bag> {
    let mut usage: HashMap<String, Bag> = HashMap::new();
    for consumer in &graph.modules {
        walk_values(&consumer.params, "", &mut |v, path| {
            let read = as_cable(v).or_else(|| as_buffer_ref(v).map(|b| (b.module, b.port)));
            if let Some((module, port)) = read {
                let token = format!("{}:{path}:{port}", consumer.module_type);
                *usage
                    .entry(module.to_string())
                    .or_default()
                    .entry(token)
                    .or_insert(0) += 1;
            }
            true
        });
    }
    usage
}

fn number_similarity(a: f64, b: f64) -> f64 {
    let denom = a.abs() + b.abs() + 1e-6;
    let rel = (a - b).abs() / denom;
    1.0 - rel.min(1.0)
}

/// The score of one feature pair and the weight it counts with.
fn feature_similarity(a: Option<&Feature>, b: Option<&Feature>) -> (f64, f64) {
    let (a, b) = match (a, b) {
        (Some(a), Some(b)) => (a, b),
        _ => {
            let w = a.map_or(0.0, Feature::weight) + b.map_or(0.0, Feature::weight);
            return (0.0, w.max(1e-6));
        }
    };
    let w = (a.weight() + b.weight()) / 2.0;
    let score = match (a, b) {
        (Feature::Number(x), Feature::Number(y)) => number_similarity(*x, *y),
        _ if a == b => 1.0,
        _ => 0.0,
    };
    (score, w)
}

/// The weighted mean feature score over every path either module has. Sums
/// run over `a`'s paths, then the paths only `b` has, each in walk order.
fn param_similarity(a: &Features, b: &Features) -> f64 {
    let mut weighted_sum = 0.0;
    let mut weight_total = 0.0;
    let keys = a
        .order
        .iter()
        .chain(b.order.iter().filter(|k| !a.by_key.contains_key(*k)));
    for key in keys {
        let (score, weight) = feature_similarity(a.by_key.get(key), b.by_key.get(key));
        weighted_sum += score * weight;
        weight_total += weight;
    }
    if weight_total <= 0.0 {
        return 0.0;
    }
    weighted_sum / weight_total
}

fn multiset_jaccard(a: &Bag, b: &Bag) -> f64 {
    let mut min_sum = 0u64;
    let mut max_sum = 0u64;
    for (key, &av) in a {
        let bv = b.get(key).copied().unwrap_or(0);
        min_sum += u64::from(av.min(bv));
        max_sum += u64::from(av.max(bv));
    }
    for (key, &bv) in b {
        if !a.contains_key(key) {
            max_sum += u64::from(bv);
        }
    }
    if max_sum == 0 {
        return 1.0;
    }
    min_sum as f64 / max_sum as f64
}

/// Everything the scores read from one graph.
struct GraphContext<'g> {
    features: HashMap<&'g str, Features>,
    downstream: HashMap<String, Bag>,
}

impl<'g> GraphContext<'g> {
    fn new(graph: &'g PatchGraph) -> Self {
        let type_by_id: HashMap<&str, &str> = graph
            .modules
            .iter()
            .map(|m| (m.id.as_str(), m.module_type.as_str()))
            .collect();
        let features = graph
            .modules
            .iter()
            .map(|m| (m.id.as_str(), extract_features(&type_by_id, &m.params)))
            .collect();
        Self {
            features,
            downstream: downstream_usage(graph),
        }
    }
}

fn module_similarity(
    desired: &ModuleSpec,
    current: &ModuleSpec,
    desired_ctx: &GraphContext,
    current_ctx: &GraphContext,
) -> f64 {
    if desired.module_type != current.module_type {
        return 0.0;
    }
    let empty_features = Features::default();
    let p_sim = param_similarity(
        desired_ctx
            .features
            .get(desired.id.as_str())
            .unwrap_or(&empty_features),
        current_ctx
            .features
            .get(current.id.as_str())
            .unwrap_or(&empty_features),
    );
    let empty_bag = Bag::new();
    let down_sim = multiset_jaccard(
        desired_ctx
            .downstream
            .get(&desired.id)
            .unwrap_or(&empty_bag),
        current_ctx
            .downstream
            .get(&current.id)
            .unwrap_or(&empty_bag),
    );

    // Params weigh more; downstream usage tells apart modules with equal params.
    let base = 0.6 * p_sim + 0.4 * down_sim;

    // A user-given id that matches is all but certain to be the same module.
    // A generated id never anchors, since it shifts with unrelated edits.
    if is_explicit_id(desired) && desired.id == current.id {
        return base.max(0.99);
    }
    base
}

/// Pairs modules of `desired` with modules of `current`, the patch playing.
/// Returns `(current id, desired id)` for every module carried over under a
/// new id, in the order the pairs were found.
pub(crate) fn reconcile(
    desired: &PatchGraph,
    current: Option<&PatchGraph>,
    options: &ReconcileOptions,
) -> Vec<(String, String)> {
    let Some(current) = current else {
        return Vec::new();
    };
    let ReconcileOptions {
        match_threshold,
        ambiguity_margin,
        debug_log,
    } = *options;

    let current_by_id: HashMap<&str, &ModuleSpec> =
        current.modules.iter().map(|m| (m.id.as_str(), m)).collect();

    // Reserved ids, and an explicit id present in both patches with the same
    // type, keep their module under the same id, so they never need a pair.
    let anchored: HashSet<&str> = desired
        .modules
        .iter()
        .filter(|m| {
            is_reserved(&m.id)
                || (is_explicit_id(m)
                    && current_by_id
                        .get(m.id.as_str())
                        .is_some_and(|cur| cur.module_type == m.module_type))
        })
        .map(|m| m.id.as_str())
        .collect();

    // Current id -> desired id, in the order found.
    let mut pairs: Vec<(String, String)> = Vec::new();

    let desired_ctx = GraphContext::new(desired);
    let current_ctx = GraphContext::new(current);

    let mut desired_by_type: Vec<(&str, Vec<&ModuleSpec>)> = Vec::new();
    for module in &desired.modules {
        if anchored.contains(module.id.as_str()) {
            continue;
        }
        match desired_by_type
            .iter_mut()
            .find(|(t, _)| *t == module.module_type)
        {
            Some((_, list)) => list.push(module),
            None => desired_by_type.push((module.module_type.as_str(), vec![module])),
        }
    }
    let mut current_by_type: HashMap<&str, Vec<&ModuleSpec>> = HashMap::new();
    for module in &current.modules {
        if is_reserved(&module.id) || anchored.contains(module.id.as_str()) {
            continue;
        }
        current_by_type
            .entry(module.module_type.as_str())
            .or_default()
            .push(module);
    }

    for (module_type, desired_list) in &desired_by_type {
        let Some(current_list) = current_by_type.get(module_type) else {
            continue;
        };
        let m = desired_list.len();
        let n = current_list.len();

        // Square weight matrix with one dummy column per desired module ("no
        // match") and dummy rows that let real columns go unused. Dummies weigh
        // the threshold, never zero, so dummy rows cannot steal real columns.
        // Weights are scores in steps of 1e-9, since the assignment needs
        // integers.
        let weight = |score: f64| (score * 1e9).round() as i64;
        let size = n + m;
        let mut weights = Matrix::new(size, size, weight(match_threshold));
        let mut scores = vec![vec![0.0; n]; m];
        for i in 0..m {
            for j in 0..n {
                let score =
                    module_similarity(desired_list[i], current_list[j], &desired_ctx, &current_ctx);
                scores[i][j] = score;
                weights[(i, j)] = weight(score);
            }
        }

        let (_, assignment) = kuhn_munkres(&weights);

        for i in 0..m {
            let col = assignment[i];
            if col >= n {
                continue;
            }
            let score = scores[i][col];
            // Second-best starts below any score, so a lone candidate is never ambiguous.
            let mut best = -1.0;
            let mut second = -1.0;
            for &s in &scores[i] {
                if s > best {
                    second = best;
                    best = s;
                } else if s > second {
                    second = s;
                }
            }
            let margin = best - second;

            let desired_id = &desired_list[i].id;
            let current_id = &current_list[col].id;

            if debug_log {
                eprintln!(
                    "[patch-remap] type={module_type} desired={desired_id} candidate={current_id} score={score:.4} best={best:.4} second={second:.4} margin={margin:.4} desiredExplicit={} currentExplicit={} sameId={}",
                    is_explicit_id(desired_list[i]),
                    is_explicit_id(current_list[col]),
                    desired_id == current_id
                );
            }
            if score < match_threshold {
                if debug_log {
                    eprintln!(
                        "[patch-remap] reject (below-threshold) desired={desired_id} score={score:.4} threshold={match_threshold:.4}"
                    );
                }
                continue;
            }
            if margin < ambiguity_margin {
                if debug_log {
                    eprintln!(
                        "[patch-remap] reject (ambiguous) desired={desired_id} best={best:.4} second={second:.4} margin={margin:.4} required={ambiguity_margin:.4}"
                    );
                }
                continue;
            }
            pairs.push((current_id.clone(), desired_id.clone()));
            if debug_log {
                eprintln!(
                    "[patch-remap] accept type={module_type} {current_id} -> {desired_id} score={score:.4}"
                );
            }
        }
    }

    pairs.retain(|(from, to)| from != to);
    pairs
}

#[cfg(test)]
#[path = "similarity_tests.rs"]
mod tests;
