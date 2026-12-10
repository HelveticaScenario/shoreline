/**
 * The steps string of a `$grid` call, which the grid writes as it is played.
 */
import { isIdentifier, type ShorelineNode } from '../ast';
import { callArguments, stringLiteral } from '../astLiterals';
import { parseShoreline } from '../parser';
import type { SourceEdit } from '../textEdit';
import { nodesAt } from '../walk';

/** The `$grid` call whose callee starts at `callStart`. */
function gridCallAt(source: string, callStart: number): ShorelineNode | null {
    const { program } = parseShoreline(source);
    return (
        nodesAt(program, callStart).findLast(
            (node) =>
                node.type === 'CallExpression' &&
                isIdentifier(node.callee) &&
                node.callee.name === '$grid' &&
                node.callee.start === callStart,
        ) ?? null
    );
}

/** The steps string of the `$grid` call at `callStart`: empty when it has
 *  none, null when there is no such call or its steps aren't a literal. */
export function gridStepsAt(source: string, callStart: number): string | null {
    const call = gridCallAt(source, callStart);
    if (!call) {
        return null;
    }
    const [steps] = callArguments(call);
    return steps ? stringLiteral(steps) : '';
}

/**
 * The edit that writes `text` as the steps of the `$grid` call at
 * `callStart`, keeping the literal's quotes unless `text` needs a template.
 * A call with no steps gains a template literal. Null when there is no such
 * call or its steps aren't a literal.
 */
export function gridStepsEdit(
    source: string,
    callStart: number,
    text: string,
): SourceEdit | null {
    const call = gridCallAt(source, callStart);
    if (!call || call.type !== 'CallExpression') {
        return null;
    }
    const [steps] = callArguments(call);
    if (!steps) {
        const open = source.indexOf('(', call.callee.end);
        return { end: open + 1, start: open + 1, text: template(text) };
    }
    if (stringLiteral(steps) === null) {
        return null;
    }
    const quote = source[steps.start];
    const keeps =
        !text.includes(quote) &&
        !text.includes('\\') &&
        (quote === '`' || !text.includes('\n'));
    return keeps
        ? { end: steps.end - 1, start: steps.start + 1, text }
        : { end: steps.end, start: steps.start, text: template(text) };
}

function template(text: string): string {
    return `\`${text}\``;
}
