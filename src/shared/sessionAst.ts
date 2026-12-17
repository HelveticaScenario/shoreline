import {
    callArguments,
    dialectForPath,
    isIdentifier,
    parseShoreline,
    signedNumericLiteral,
    walkAst,
} from '@shoreline/lang';

export interface PatchTempoMeta {
    tempo?: number;
    numerator?: number;
    denominator?: number;
}

/**
 * Statically extract top-level `$setTempo(bpm)` and `$setTimeSignature(num, den)`
 * numeric literals from a patch source so the Host session clock mirrors the
 * patch's tempo and meter.
 */
export function extractPatchTempoMeta(
    source: string,
    filePath?: string,
): PatchTempoMeta {
    const parsed = parseShoreline(source, {
        dialect: dialectForPath(filePath),
    });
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
