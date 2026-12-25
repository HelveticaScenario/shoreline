/**
 * The DSL types of a `$keyframes` keyframe and curve, named so the
 * signature reads `keyframes: Keyframe[]`. They mirror the engine's schema
 * for `KeyframeSchema` and `KeyframeCurve`; `keyframeTypes.test.ts` checks
 * that they say the same once their slot labels are dropped.
 */

export const KEYFRAME_CURVE_TYPE = `
  | [bend: Poly<Signal>]
  | [length: Poly<Signal>, angle: Poly<Signal>]
  | [length1: Poly<Signal>, angle1: Poly<Signal>, length2: Poly<Signal>, angle2: Poly<Signal>]
  | Signal`;

export const KEYFRAME_TYPE = `
  | [value: Poly<Signal>]
  | [value: Poly<Signal>, position: number]
  | [value: Poly<Signal>, position: number, curve: KeyframeCurve]
  | [value: Poly<Signal>, position: null | undefined, curve: KeyframeCurve]
  | Signal`;

export const KEYFRAME_CURVE_DECLARATION = `/**
 * The curve a \`$keyframes\` segment takes to the next keyframe. A number
 * from -5 to 5 bends it (positive starts slowly, negative starts fast), and
 * \`[bend]\` takes a bend per lane. \`[length1, angle1, length2, angle2]\`
 * is a cubic bezier whose handles hang from each keyframe: length 0 to 5
 * reaches across the segment flat or 10 V straight up or down, and angle
 * -5 to 5 points from straight down through along the segment (0) to
 * straight up. \`[length, angle]\` is a quadratic whose control point hangs
 * from the middle of the line between the keyframes, angle 0 straight up.
 * Any number can be a signal. Two keyframes at one position jump from one
 * value to the other.
 */
type KeyframeCurve =${KEYFRAME_CURVE_TYPE};`;

export const KEYFRAME_DECLARATION = `/**
 * One \`$keyframes\` keyframe: a bare value, spaced evenly between its timed
 * neighbours, or \`[value, position?, curve?]\` with a position from 0 to 1
 * (\`null\` to space it evenly) and the curve of the segment after it.
 */
type Keyframe =${KEYFRAME_TYPE};`;
