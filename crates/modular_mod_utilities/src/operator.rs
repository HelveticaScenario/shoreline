//! Operator modules: an input combined lane by lane with one operand
//! that glides when it is edited, so a changed amount never clicks. Each is
//! stamped by [`operator_module!`] from the combining expression; the update
//! and block paths here are shared by all of them, and so is the rule for the
//! output's bounds: every operator is monotonic in each argument, so the
//! bounds are the input's mapped through the operation (see
//! [`Bounds::combine`]).

use std::ops::Range;

use modular_dsp_common::utils::Sample;
use modular_runtime::block_input::{self, InputScratch};
use modular_runtime::block_port::BlockPort;
use modular_runtime::bounds::Bounds;
use modular_runtime::poly::{PolyOutput, PolySignal};
use modular_runtime::types::SwapGlide;

/// How a module combines its input with its operand.
pub(super) trait Combine {
    fn apply<T: Sample>(input: T, operand: T) -> T;

    /// The form of the operand that glides. A module whose result moves too
    /// far for small steps of its operand glides a steadier form, and
    /// combines with it through [`apply_glided`](Self::apply_glided) only
    /// while a glide runs; settled, it applies the operand exactly.
    #[inline(always)]
    fn glide_form<T: Sample>(operand: T) -> T {
        operand
    }

    /// [`apply`](Self::apply) with the operand in its [`glide_form`](Self::glide_form).
    #[inline(always)]
    fn apply_glided<T: Sample>(input: T, form: T) -> T {
        Self::apply(input, form)
    }
}

/// The output's bounds for one lane: the input's through the operation,
/// at the glided operand while a glide runs.
#[inline(always)]
fn bounds<C: Combine>(input: Bounds, operand: Bounds, glided: Option<f32>) -> Bounds {
    match glided {
        Some(form) => input.map(|x| C::apply_glided(x, form)),
        None => input.combine(operand, C::apply),
    }
}

/// One sample of every lane. Outside a glide the operand is applied raw,
/// exactly as [`process_block`] applies it, and at full precision when `out`
/// is f64, since the operand may be an f64 cable itself.
#[inline(always)]
pub(super) fn update<C: Combine>(
    input: &PolySignal,
    operand: &PolySignal,
    glides: &mut [SwapGlide],
    out: &mut PolyOutput,
    lanes: usize,
    sample_rate: f32,
) {
    if out.is_f64() {
        for (i, glide) in glides[..lanes].iter_mut().enumerate() {
            let mark = operand.glide_mark(i);
            let x = input.get_value_f64(i);
            let mut glided = None;
            let value = if glide.will_glide(mark) {
                let form = glide.follow(C::glide_form(operand.get_value(i)), mark, sample_rate);
                if glide.gliding() {
                    glided = Some(form);
                    C::apply_glided(x, form as f64)
                } else {
                    C::apply(x, operand.get_value_f64(i))
                }
            } else {
                let y = operand.get_value_f64(i);
                glide.settle(C::glide_form(y) as f32, mark);
                C::apply(x, y)
            };
            out.set_f64(i, value);
            if out.stores_bounds() {
                let b = bounds::<C>(input.get_bounds(i), operand.get_bounds(i), glided);
                out.set_bounds(i, b);
            }
        }
        return;
    }
    for (i, glide) in glides[..lanes].iter_mut().enumerate() {
        let (x, y) = (input.get_value(i), operand.get_value(i));
        let form = glide.follow(C::glide_form(y), operand.glide_mark(i), sample_rate);
        let glided = glide.gliding().then_some(form);
        let value = match glided {
            Some(form) => C::apply_glided(x, form),
            None => C::apply(x, y),
        };
        out.set(i, value);
        if out.stores_bounds() {
            out.set_bounds(
                i,
                bounds::<C>(input.get_bounds(i), operand.get_bounds(i), glided),
            );
        }
    }
}

/// The block path; `None` while any lane's operand glides.
#[inline(always)]
pub(super) fn process_block<C: Combine>(
    input: &PolySignal,
    operand: &PolySignal,
    glides: &mut [SwapGlide],
    out: &mut BlockPort,
    range: Range<usize>,
    lanes: usize,
) -> Option<()> {
    let glides = &mut glides[..lanes];
    if operand.glides_pending(glides) {
        return None;
    }
    let (mut s0, mut s1) = (InputScratch::new(), InputScratch::new());
    let x = input.block_input(range.clone(), lanes, &mut s0)?;
    let y = operand.block_input(range.clone(), lanes, &mut s1)?;
    out.fill_bounds_with(range.clone(), |lane| {
        let x = input.block_bounds(range.clone(), lane)?;
        Some(bounds::<C>(
            x,
            operand.block_bounds(range.clone(), lane)?,
            None,
        ))
    })?;
    for (i, (glide, &last)) in glides.iter_mut().zip(y.row(range.end - 1)).enumerate() {
        glide.settle(C::glide_form(last), operand.glide_mark(i));
    }
    block_input::map(out, range, [x, y], |[x, y]| C::apply(x, y));
    Some(())
}

/// Stamp an operator module: `input` and one operand (the two positional
/// args), one output at the precision of its inputs, and `|x, y| combine`
/// applied per sample at either precision. An optional
/// `glide = (|y| form, |x, form| combine)` sets [`Combine::glide_form`] and
/// [`Combine::apply_glided`], and `operand_bounds = constant` bounds the
/// output only while the operand holds a constant. The expressions run over a
/// generic [`Sample`] `T`.
macro_rules! operator_module {
    (
        $Module:ident,
        name = $name:literal,
        docs = $docs:path,
        input = $input_doc:literal,
        operand = $operand:ident: $operand_doc:literal
            $(, default = $default:literal)?
            $(, range = $range:tt)?
            , control_range = ($lo:literal, $hi:literal),
        output = $output_doc:literal,
        $(glide = (|$g:ident| $form:expr, |$gx:ident, $gf:ident| $glided:expr),)?
        $(operand_bounds = $operand_bounds:ident,)?
        |$x:ident, $y:ident| $combine:expr $(,)?
    ) => {
        paste::paste! {
            #[params]
            #[derive(Clone, deserr::Deserr, schemars::JsonSchema, Connect, LaneCount)]
            #[serde(rename_all = "camelCase")]
            #[deserr(rename_all = camelCase, deny_unknown_fields)]
            struct [<$Module Params>] {
                #[input($input_doc, type = audio, bounds)]
                input: modular_runtime::poly::PolySignal,
                #[input(
                    $operand_doc,
                    type = control,
                    bounds $(= $operand_bounds)?,
                    $(default = $default,)?
                    $(range = $range,)?
                    control_range = ($lo, $hi),
                )]
                $operand: modular_runtime::poly::PolySignal,
            }

            #[derive(Outputs, schemars::JsonSchema)]
            #[serde(rename_all = "camelCase")]
            struct [<$Module Outputs>] {
                #[output("output", $output_doc, type = cv, precision = inherit, bounds = input, default)]
                sample: modular_runtime::poly::PolyOutput,
            }

            #[module(name = $name, docs = $docs, args(input, $operand), block)]
            pub struct $Module {
                outputs: [<$Module Outputs>],
                params: [<$Module Params>],
                lane_state: Box<[modular_runtime::types::SwapGlide]>,
            }

            struct [<$Module Combine>];

            impl crate::operator::Combine for [<$Module Combine>] {
                #[inline(always)]
                fn apply<T: modular_dsp_common::utils::Sample>($x: T, $y: T) -> T {
                    $combine
                }

                $(
                    #[inline(always)]
                    fn glide_form<T: modular_dsp_common::utils::Sample>($g: T) -> T {
                        $form
                    }

                    #[inline(always)]
                    fn apply_glided<T: modular_dsp_common::utils::Sample>($gx: T, $gf: T) -> T {
                        $glided
                    }
                )?
            }

            impl $Module {
                fn update(&mut self, sample_rate: f32) {
                    let lanes = self.lane_count();
                    crate::operator::update::<[<$Module Combine>]>(
                        &self.params.input,
                        &self.params.$operand,
                        &mut self.lane_state,
                        &mut self.outputs.sample,
                        lanes,
                        sample_rate,
                    );
                }

                fn process_block(
                    &mut self,
                    outputs: &mut [<$Module BlockOutputs>],
                    range: std::ops::Range<usize>,
                    _sample_rate: f32,
                ) -> Option<()> {
                    let lanes = self.lane_count();
                    crate::operator::process_block::<[<$Module Combine>]>(
                        &self.params.input,
                        &self.params.$operand,
                        &mut self.lane_state,
                        &mut outputs.sample,
                        range,
                        lanes,
                    )
                }
            }

            message_handlers!(impl $Module {});
        }
    };
}

pub(super) use operator_module;
