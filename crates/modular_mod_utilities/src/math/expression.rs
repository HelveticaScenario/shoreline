//! The compiled form of a `$math` expression.
//!
//! `fasteval` parses and simplifies the formula. Its own evaluator allocates
//! for every custom function call and every error, so the result is lowered,
//! off the audio thread, to an [`Expression`] that evaluates without touching
//! the heap.

use fasteval::compiler::IC;
use fasteval::parser::{ExpressionOrString, PrintFunc};
use fasteval::slab::{CompileSlab, ParseSlab};
use fasteval::{Compiler, Instruction, InstructionI, Parser, Slab};
use modular_dsp_common::utils::{hz_to_voct_f64, voct_to_hz_f64};

/// The values an expression reads by name.
pub(super) struct Variables {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub t: f64,
}

/// What a name in an expression stands for.
pub(super) enum Name {
    Variable(fn(&Variables) -> f64),
    /// A function of its first argument.
    Function(fn(f64) -> f64),
    Unknown,
}

impl Name {
    fn resolve(name: &str) -> Self {
        match name {
            "x" => Name::Variable(|v| v.x),
            "y" => Name::Variable(|v| v.y),
            "z" => Name::Variable(|v| v.z),
            "t" => Name::Variable(|v| v.t),
            "vToHz" => Name::Function(voct_to_hz_f64),
            "hzToV" => Name::Function(hz_to_voct_f64),
            _ => Name::Unknown,
        }
    }
}

pub(super) enum Expression {
    Constant(f64),
    /// A variable or custom function, with every argument it is written with.
    Named(Name, Box<[Expression]>),
    Unary(fn(f64) -> f64, Box<Expression>),
    Binary(fn(f64, f64) -> f64, Box<(Expression, Expression)>),
    /// The right side is evaluated only when the left is nonzero.
    And(Box<(Expression, Expression)>),
    /// The right side is evaluated only when the left is zero.
    Or(Box<(Expression, Expression)>),
    /// Every expression in turn, with the last one's value, or 0 for none.
    Sequence(Box<[Expression]>),
    /// Has no value.
    Undefined,
}

impl Default for Expression {
    fn default() -> Self {
        Expression::Constant(f64::NAN)
    }
}

impl Expression {
    pub(super) fn parse(source: &str) -> Result<Self, fasteval::Error> {
        let mut slab = Slab::new();
        let parsed = Parser::new().parse(source, &mut slab.ps)?;
        let instruction = parsed.from(&slab.ps).compile(&slab.ps, &mut slab.cs);
        let lowering = Lowering {
            parsed: &slab.ps,
            compiled: &slab.cs,
        };
        Ok(lowering.instruction(&instruction))
    }

    /// The expression's value, or `None` when it needs an undefined name or a
    /// function's missing argument.
    pub(super) fn eval(&self, variables: &Variables) -> Option<f64> {
        Some(match self {
            Expression::Constant(value) => *value,
            Expression::Named(name, arguments) => {
                let mut first = None;
                for argument in arguments {
                    let value = argument.eval(variables)?;
                    first.get_or_insert(value);
                }
                match name {
                    Name::Variable(read) => read(variables),
                    Name::Function(function) => function(first?),
                    Name::Unknown => return None,
                }
            }
            Expression::Unary(op, operand) => op(operand.eval(variables)?),
            Expression::Binary(op, operands) => {
                let left = operands.0.eval(variables)?;
                op(left, operands.1.eval(variables)?)
            }
            Expression::And(operands) => {
                let left = operands.0.eval(variables)?;
                if equal(left, 0.0) {
                    left
                } else {
                    operands.1.eval(variables)?
                }
            }
            Expression::Or(operands) => {
                let left = operands.0.eval(variables)?;
                if not_equal(left, 0.0) {
                    left
                } else {
                    operands.1.eval(variables)?
                }
            }
            Expression::Sequence(expressions) => {
                let mut last = 0.0;
                for expression in expressions {
                    last = expression.eval(variables)?;
                }
                last
            }
            Expression::Undefined => return None,
        })
    }
}

struct Lowering<'a> {
    parsed: &'a ParseSlab,
    compiled: &'a CompileSlab,
}

impl Lowering<'_> {
    fn instruction(&self, instruction: &Instruction) -> Expression {
        use Instruction::*;
        match instruction {
            IConst(value) => Expression::Constant(*value),

            INeg(i) => self.unary(|v| -v, i),
            INot(i) => self.unary(|v| truth(equal(v, 0.0)), i),
            IInv(i) => self.unary(|v| 1.0 / v, i),

            IAdd(l, r) => self.binary(|l, r| l + r, &IC::I(*l), r),
            IMul(l, r) => self.binary(|l, r| l * r, &IC::I(*l), r),
            IMod { dividend, divisor } => self.binary(|l, r| l % r, dividend, divisor),
            IExp { base, power } => self.binary(f64::powf, base, power),

            ILT(l, r) => self.binary(|l, r| truth(l < r), l, r),
            ILTE(l, r) => self.binary(|l, r| truth(l <= r), l, r),
            IEQ(l, r) => self.binary(|l, r| truth(equal(l, r)), l, r),
            INE(l, r) => self.binary(|l, r| truth(not_equal(l, r)), l, r),
            IGTE(l, r) => self.binary(|l, r| truth(l >= r), l, r),
            IGT(l, r) => self.binary(|l, r| truth(l > r), l, r),

            IAND(l, r) => Expression::And(Box::new((self.index(l), self.operand(r)))),
            IOR(l, r) => Expression::Or(Box::new((self.index(l), self.operand(r)))),

            IVar(name) => Expression::Named(Name::resolve(name), Box::default()),
            IFunc { name, args } => Expression::Named(
                Name::resolve(name),
                args.iter().map(|arg| self.operand(arg)).collect(),
            ),
            IPrintFunc(print) => self.print(print),

            IFuncInt(i) => self.unary(f64::trunc, i),
            IFuncCeil(i) => self.unary(f64::ceil, i),
            IFuncFloor(i) => self.unary(f64::floor, i),
            IFuncAbs(i) => self.unary(f64::abs, i),
            IFuncSign(i) => self.unary(f64::signum, i),
            IFuncLog { base, of } => self.binary(log, base, of),
            IFuncRound { modulus, of } => {
                self.binary(|modulus, of| (of / modulus).round() * modulus, modulus, of)
            }
            IFuncMin(l, r) => self.binary(min, &IC::I(*l), r),
            IFuncMax(l, r) => self.binary(max, &IC::I(*l), r),

            IFuncSin(i) => self.unary(f64::sin, i),
            IFuncCos(i) => self.unary(f64::cos, i),
            IFuncTan(i) => self.unary(f64::tan, i),
            IFuncASin(i) => self.unary(f64::asin, i),
            IFuncACos(i) => self.unary(f64::acos, i),
            IFuncATan(i) => self.unary(f64::atan, i),
            IFuncSinH(i) => self.unary(f64::sinh, i),
            IFuncCosH(i) => self.unary(f64::cosh, i),
            IFuncTanH(i) => self.unary(f64::tanh, i),
            IFuncASinH(i) => self.unary(f64::asinh, i),
            IFuncACosH(i) => self.unary(f64::acosh, i),
            IFuncATanH(i) => self.unary(f64::atanh, i),
        }
    }

    fn index(&self, index: &InstructionI) -> Expression {
        self.instruction(self.compiled.get_instr(*index))
    }

    fn operand(&self, operand: &IC) -> Expression {
        match operand {
            IC::I(index) => self.index(index),
            IC::C(value) => Expression::Constant(*value),
        }
    }

    fn unary(&self, op: fn(f64) -> f64, operand: &InstructionI) -> Expression {
        Expression::Unary(op, Box::new(self.index(operand)))
    }

    fn binary(&self, op: fn(f64, f64) -> f64, left: &IC, right: &IC) -> Expression {
        Expression::Binary(op, Box::new((self.operand(left), self.operand(right))))
    }

    /// `print(...)` has the value of its last expression and prints nothing,
    /// because the audio thread cannot write to a terminal. Its arguments are
    /// simplified like the rest of the formula, so `print(e)` equals `e`. A
    /// leading format string has no value, as in `fasteval`.
    fn print(&self, print: &PrintFunc) -> Expression {
        if let Some(ExpressionOrString::EStr(format)) = print.0.first()
            && format.contains('%')
        {
            return Expression::Undefined;
        }
        let expressions = print.0.iter().filter_map(|argument| match argument {
            ExpressionOrString::EStr(_) => None,
            // `fasteval` leaves these uncompiled, so each gets its own slab.
            ExpressionOrString::EExpr(index) => {
                let mut slab = Slab::new();
                let instruction = self
                    .parsed
                    .get_expr(*index)
                    .compile(self.parsed, &mut slab.cs);
                let lowering = Lowering {
                    parsed: self.parsed,
                    compiled: &slab.cs,
                };
                Some(lowering.instruction(&instruction))
            }
        });
        Expression::Sequence(expressions.collect())
    }
}

/// How far apart two values `fasteval` calls equal may be.
const EQUAL_WITHIN: f64 = 8.0 * f64::EPSILON;

fn equal(l: f64, r: f64) -> bool {
    (l - r).abs() <= EQUAL_WITHIN
}

/// NaN is neither equal nor unequal to anything.
fn not_equal(l: f64, r: f64) -> bool {
    (l - r).abs() > EQUAL_WITHIN
}

fn truth(value: bool) -> f64 {
    if value { 1.0 } else { 0.0 }
}

fn log(base: f64, of: f64) -> f64 {
    if equal(base, 2.0) {
        of.log2()
    } else if equal(base, 10.0) {
        of.log10()
    } else {
        of.log(base)
    }
}

/// NaN when either side is, unlike `f64::min`.
fn min(l: f64, r: f64) -> f64 {
    if l.is_nan() || r.is_nan() {
        f64::NAN
    } else if l < r {
        l
    } else {
        r
    }
}

/// NaN when either side is, unlike `f64::max`.
fn max(l: f64, r: f64) -> f64 {
    if l.is_nan() || r.is_nan() {
        f64::NAN
    } else if l > r {
        l
    } else {
        r
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use fasteval::Evaler;

    fn fasteval_value(source: &str, v: &Variables) -> Option<f64> {
        let mut slab = Slab::new();
        let instruction = Parser::new()
            .parse(source, &mut slab.ps)
            .unwrap()
            .from(&slab.ps)
            .compile(&slab.ps, &mut slab.cs);
        let mut names = |name: &str, args: Vec<f64>| match name {
            "x" => Some(v.x),
            "y" => Some(v.y),
            "z" => Some(v.z),
            "t" => Some(v.t),
            "vToHz" => args.first().map(|a| voct_to_hz_f64(*a)),
            "hzToV" => args.first().map(|a| hz_to_voct_f64(*a)),
            _ => None,
        };
        instruction.eval(&slab, &mut names).ok()
    }

    /// Every operator and function has the value `fasteval` gives it.
    #[test]
    fn agrees_with_fasteval() {
        let sources = [
            "",
            "1",
            "x",
            "-x",
            "+x",
            "!x",
            "1/x",
            "x + y - z",
            "x * y / z",
            "x % y",
            "x ^ y",
            "x ^ y ^ 2",
            "2 ^ x",
            "x * 2 + y * 3 + z * 4 + t",
            "x < y",
            "x <= y",
            "x == y",
            "x != y",
            "x >= y",
            "x > y",
            "x && y",
            "x and y",
            "x || y",
            "x or y",
            "x && nope",
            "x || nope",
            "(x > 0) * y + !(x > 0) * z",
            "int(x)",
            "ceil(x)",
            "floor(x)",
            "abs(x)",
            "sign(x)",
            "log(x)",
            "log(2, x)",
            "log(10, x)",
            "log(y, x)",
            "round(x)",
            "round(0.25, x)",
            "round(y, x)",
            "min(x, y)",
            "min(x, y, z, 1)",
            "min(x)",
            "max(x, y)",
            "max(x, y, z, 1)",
            "sin(x)",
            "cos(x)",
            "tan(x)",
            "asin(x)",
            "acos(x)",
            "atan(x)",
            "sinh(x)",
            "cosh(x)",
            "tanh(x)",
            "asinh(x)",
            "acosh(x)",
            "atanh(x)",
            "e()",
            "pi() * x",
            "vToHz(x)",
            "hzToV(x)",
            "hzToV(vToHz(x) + y)",
            "vToHz(1)",
            "vToHz()",
            "vToHz",
            "vToHz(x, y)",
            "vToHz(x, nope)",
            "x()",
            "x(y)",
            "x(nope)",
            "nope",
            "nope(x)",
            "x + nope",
            "sin(nope)",
        ];
        let values = [
            f64::NAN,
            f64::INFINITY,
            -2.5,
            -1.0,
            0.0,
            1e-16,
            0.5,
            1.0,
            3.0,
        ];
        for source in sources {
            // The empty expression does not parse.
            let Ok(expression) = Expression::parse(source) else {
                assert_eq!(source, "");
                continue;
            };
            for (i, &x) in values.iter().enumerate() {
                for (j, &y) in values.iter().enumerate() {
                    let z = values[(i + 2 * j) % values.len()];
                    let v = Variables { x, y, z, t: 0.75 };
                    let (ours, theirs) = (expression.eval(&v), fasteval_value(source, &v));
                    let same = match (ours, theirs) {
                        (Some(a), Some(b)) => a == b || (a.is_nan() && b.is_nan()),
                        (a, b) => a.is_none() && b.is_none(),
                    };
                    assert!(same, "{source} at {x}, {y}, {z}: {ours:?} vs {theirs:?}");
                }
            }
        }
    }

    #[test]
    fn print_has_the_value_of_its_last_expression() {
        let v = Variables {
            x: 2.0,
            y: 3.0,
            z: 0.0,
            t: 0.0,
        };
        let value = |source: &str| Expression::parse(source).unwrap().eval(&v);
        assert_eq!(value(r#"print("x is", x * 2)"#), Some(4.0));
        assert_eq!(value("1 + print(x, vToHz(0), y)"), Some(4.0));
        assert_eq!(value(r#"print("hello")"#), Some(0.0));
        for source in ["!!x", "x / 3", "x > 0 || nope"] {
            assert_eq!(value(&format!("print({source})")), value(source));
        }
        assert_eq!(value("print(nope, x)"), None);
        assert_eq!(value(r#"print("%d", x)"#), None);
    }
}
