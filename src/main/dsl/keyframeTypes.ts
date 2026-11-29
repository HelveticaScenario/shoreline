/**
 * The DSL types of a `$keyframes` keyframe and curve, named so the
 * signature reads `keyframes: Keyframe[]`. They mirror the engine's schema
 * for `KeyframeSchema` and `KeyframeCurve`; `keyframeTypes.test.ts` checks
 * that they say the same once their slot labels are dropped.
 */

export const KEYFRAME_CURVE_TYPE = `
  | [bend: Poly<Signal>]
  | [x: Poly<Signal>, y: Poly<Signal>]
  | [x1: Poly<Signal>, y1: Poly<Signal>, x2: Poly<Signal>, y2: Poly<Signal>]
  | Signal`;

export const KEYFRAME_TYPE = `
  | [value: Poly<Signal>]
  | [value: Poly<Signal>, position: number]
  | [value: Poly<Signal>, position: number, curve: KeyframeCurve]
  | [value: Poly<Signal>, position: null | undefined, curve: KeyframeCurve]
  | Signal`;

export const KEYFRAME_DECLARATIONS = `
/**
 * The curve a \`$keyframes\` segment takes to the next keyframe. A number
 * from -5 to 5 bends it (positive starts slowly, negative starts fast), and
 * \`[bend]\` takes a bend per lane. \`[x, y]\` is a quadratic bezier and
 * \`[x1, y1, x2, y2]\` a cubic, their control points 0 to 5 across the
 * segment: x along its time, y up its rise, which may overshoot. Any number
 * can be a signal. Two keyframes at one position jump from one value to the
 * other.
 */
type KeyframeCurve =${KEYFRAME_CURVE_TYPE};

/**
 * One \`$keyframes\` keyframe: a bare value, spaced evenly between its timed
 * neighbours, or \`[value, position?, curve?]\` with a position from 0 to 1
 * (\`null\` to space it evenly) and the curve of the segment after it.
 */
type Keyframe =${KEYFRAME_TYPE};
`;
