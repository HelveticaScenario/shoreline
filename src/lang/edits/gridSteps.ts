/**
 * The steps string of a `$grid` call, which the grid writes as it is played.
 */
import { isIdentifier, type CallExpression } from '../ast';
import { callArguments, stringLiteral } from '../astLiterals';
import { parseShoreline } from '../parser';
import type { SourceEdit } from '../textEdit';
import { nodesAt } from '../walk';

/** The `$grid` call whose callee starts at `callStart`. */
function gridCallAt(source: string, callStart: number): CallExpression | null {
    const { program } = parseShoreline(source);
    return (
        nodesAt(program, callStart).findLast(
            (node): node is CallExpression =>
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
 * A call with no steps gains a template literal. Steps that first take
 * several lines are indented under the call.
 * Null when there is no such call or its steps aren't a literal.
 */
export function gridStepsEdit(
    source: string,
    callStart: number,
    text: string,
): SourceEdit | null {
    const call = gridCallAt(source, callStart);
    if (!call) {
        return null;
    }
    const [steps] = callArguments(call);
    const current = steps ? stringLiteral(steps) : '';
    if (current === null) {
        return null;
    }
    if (text.includes('\n') && !current.includes('\n')) {
        text = indented(source, callStart, text);
    }
    if (!steps) {
        const open = source.indexOf('(', call.callee.end);
        return { end: open + 1, start: open + 1, text: template(text) };
    }
    const quote = source[steps.start];
    const keeps =
        !text.includes(quote) && (quote === '`' || !text.includes('\n'));
    return keeps
        ? { end: steps.end - 1, start: steps.start + 1, text }
        : { end: steps.end, start: steps.start, text: template(text) };
}

/** `text` with each line after its first indented as the call's line is,
 *  so steps laid out from column 0 sit under the call and a closing quote on
 *  a line of its own lines up with it. */
function indented(source: string, callStart: number, text: string): string {
    const lineStart = source.lastIndexOf('\n', callStart - 1) + 1;
    const base = /^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? '';
    const lines = text.split('\n');
    return lines
        .map((line, i) =>
            i === 0 || (line === '' && i < lines.length - 1)
                ? line
                : base + line,
        )
        .join('\n');
}

function template(text: string): string {
    return `\`${text}\``;
}
