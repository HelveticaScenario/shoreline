import {
    callArguments,
    isIdentifier,
    parseShoreline,
    signedNumericLiteral,
    walkAst,
} from '@shoreline/lang';

/** A clock's rate: its tempo and time signature. */
export interface TempoMeta {
    tempo: number;
    numerator: number;
    denominator: number;
}

export type PatchTempoMeta = Partial<TempoMeta>;

/**
 * Statically extract top-level `$setTempo(bpm)` and `$setTimeSignature(num, den)`
 * numeric literals from a patch source so the Host session clock mirrors the
 * patch's tempo and meter.
 */
export function extractPatchTempoMeta(source: string): PatchTempoMeta {
    const parsed = parseShoreline(source);
    const meta: PatchTempoMeta = {};
    walkAst(parsed.program, (node) => {
        if (
            node.type === 'FunctionDeclaration' ||
            node.type === 'FunctionExpression' ||
            node.type === 'ArrowFunctionExpression'
        ) {
            return false;
        }
        if (node.type !== 'CallExpression' || !isIdentifier(node.callee)) {
            return;
        }
        if (node.callee.name === '$setTempo') {
            const bpm = signedNumericLiteral(callArguments(node)[0]);
            if (
                bpm !== null &&
                Number.isFinite(bpm) &&
                bpm >= 1 &&
                bpm <= 999
            ) {
                meta.tempo = bpm;
            }
        } else if (node.callee.name === '$setTimeSignature') {
            const args = callArguments(node);
            const num = signedNumericLiteral(args[0]);
            const den = signedNumericLiteral(args[1]);
            if (
                num !== null &&
                Number.isInteger(num) &&
                num >= 1 &&
                num <= 64
            ) {
                meta.numerator = num;
            }
            if (
                den !== null &&
                Number.isInteger(den) &&
                den >= 1 &&
                den <= 64
            ) {
                meta.denominator = den;
            }
        }
    });
    return meta;
}
