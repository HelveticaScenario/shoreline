/**
 * The steps string, scale and struct of a `$grid` call, which the grid
 * writes as it is played.
 */
import { isIdentifier, type CallExpression, type ShorelineNode } from '../ast';
import { callArguments, stringLiteral } from '../astLiterals';
import { parseShoreline } from '../parser';
import type { SourceEdit } from '../textEdit';
import { nodesAt } from '../walk';
import { addConfigProperty, configOf } from './callEdits';
import type { CodeStyle } from './listEdits';
import { propertyName } from '../nodeQueries';
import {
    argumentList,
    objectList,
    propertiesOf,
    removalSpan,
} from './nodeLists';

/** The `$grid` call whose callee starts at `callStart`. */
function gridCallAt(
    source: string,
    callStart: number,
    { program } = parseShoreline(source),
): CallExpression | null {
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
 * A call with no steps gains a template literal. Steps on several lines
 * are indented under the call.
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
    if (text.includes('\n')) {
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

/** A field of a `$grid`'s options that the grid writes. */
export type GridOption = 'scale' | 'struct';

/** The `name` field of the `$grid` call's options, if any. */
function optionField(
    call: CallExpression,
    name: GridOption,
): { options: ShorelineNode; field: ShorelineNode; index: number } | null {
    const options = configOf(call, 1);
    if (!options) {
        return null;
    }
    const fields = propertiesOf(options);
    const index = fields.findIndex(
        (field) => field.type === 'Property' && propertyName(field) === name,
    );
    return index === -1 ? null : { field: fields[index], index, options };
}

/** Option `name` of the `$grid` call at `callStart`: null when it has none,
 *  undefined when there is no such call or the option isn't a literal. */
export function gridOptionAt(
    source: string,
    callStart: number,
    name: GridOption,
): string | null | undefined {
    const call = gridCallAt(source, callStart);
    if (!call) {
        return undefined;
    }
    const found = optionField(call, name);
    if (!found) {
        return null;
    }
    return 'value' in found.field
        ? (stringLiteral(found.field.value as ShorelineNode) ?? undefined)
        : undefined;
}

/**
 * The edit that sets option `name` of the `$grid` call at `callStart` to
 * `value`, or takes it out for null, dropping options left empty. A value on
 * several lines is a template, indented under the call. Null when nothing
 * changes or the call can't take it.
 */
export function gridOptionEdit(
    source: string,
    callStart: number,
    name: GridOption,
    value: string | null,
    layout: CodeStyle,
): SourceEdit | null {
    const call = gridCallAt(source, callStart);
    if (value?.includes('\n')) {
        value = indented(source, callStart, value);
    }
    if (!call || gridOptionAt(source, callStart, name) === value) {
        return null;
    }
    const found = optionField(call, name);
    const quote = layout.quote === '"' ? '"' : "'";
    const written = value?.includes('\n')
        ? template(value)
        : quote + (value ?? '') + quote;
    if (found && value !== null) {
        const node = (found.field as { value: ShorelineNode }).value;
        return { end: node.end, start: node.start, text: written };
    }
    if (found) {
        const single = propertiesOf(found.options).length === 1;
        const list = single
            ? argumentList(call, source)
            : objectList(found.options, source);
        return list
            ? {
                  ...removalSpan(source, list, single ? 1 : found.index),
                  text: '',
              }
            : null;
    }
    if (value === null) {
        return null;
    }
    if (callArguments(call).length === 0) {
        const open = source.indexOf('(', call.callee.end);
        return {
            end: open + 1,
            start: open + 1,
            text: `${template('')}, { ${name}: ${written} }`,
        };
    }
    const parsed = parseShoreline(source);
    const inParsed = gridCallAt(source, callStart, parsed);
    return inParsed
        ? addConfigProperty(parsed, inParsed, 1, `${name}: ${written}`, layout)
        : null;
}
