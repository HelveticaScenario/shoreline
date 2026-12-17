import { outerRange, type ShorelineNode } from '../ast';
import { eolOf, indentAt, lineHead } from '../edits/sourceText';
import { NAME_PART } from '../nodeQueries';
import type { ParseResult } from '../parser';
import {
    applyEdit,
    applyEdits,
    editWithin,
    type SourceEdit,
} from '../textEdit';
import type { PlacedNode } from '../walk';
import { insertionOffset, type Place } from './place';
import type { StatementRange } from './selection';

const INDENT = '    ';
const NAME = new RegExp(NAME_PART, 'u');

/** `name` in place of `node`, with space where a word is right next to it. */
function replacement(
    source: string,
    node: ShorelineNode,
    name: string,
): SourceEdit {
    const { end, start } = outerRange(node);
    const before = NAME.test(source[start - 1] ?? '') ? ' ' : '';
    const after = NAME.test(source[end] ?? '') ? ' ' : '';
    return { end, start, text: `${before}${name}${after}` };
}

/** The text of a value, in its parentheses when they hold anything it needs. */
export function valueText(
    { comments, source }: ParseResult,
    node: ShorelineNode,
    edits: readonly SourceEdit[],
): string {
    const outer = outerRange(node);
    const keepsParens =
        node.type === 'SequenceExpression' ||
        comments.some(
            (c) =>
                (c.start >= outer.start && c.end <= node.start) ||
                (c.start >= node.end && c.end <= outer.end),
        );
    const { end, start } = keepsParens ? outer : node;
    return applyEdits(
        source.slice(start, end),
        edits.map((edit) => editWithin(edit, start)),
    ).text;
}

interface Layout {
    eol: string;
    indent: string;
    /** Whether nothing but space comes before it on its line. */
    startsLine: boolean;
}

function layoutAt(source: string, offset: number): Layout {
    return {
        eol: eolOf(source),
        indent: indentAt(source, offset),
        startsLine: lineHead(source, offset).trim() === '',
    };
}

/** A declaration on lines of its own at `at`, where a statement starts. */
function declarationAt(
    source: string,
    at: number,
    write: (layout: Layout) => string,
): SourceEdit {
    const layout = layoutAt(source, at);
    const gap = layout.startsLine ? layout.eol + layout.indent : ' ';
    return { end: at, start: at, text: write(layout) + gap };
}

/** The edits that make a constant of `value`, declared by `declaration`. */
export function constantEdits(
    parsed: ParseResult,
    { node: value, path }: PlacedNode,
    place: Place,
    name: string,
    declaration: string,
): SourceEdit[] {
    const { source } = parsed;
    const statement = path.at(-1)!.node;
    const statementOwner = path.at(-2)?.node;
    const isBlockResult =
        statementOwner?.type === 'BlockExpression' &&
        statementOwner.body.at(-1) === statement;
    const isWhole = statement.type === 'ExpressionStatement' && !isBlockResult;
    const use = replacement(source, value, name);
    // What is written after a whole statement's value stays after it.
    const rest = isWhole
        ? source.slice(outerRange(value).end, statement.end)
        : '';
    const whole =
        rest === ''
            ? declaration
            : (declaration.endsWith(';')
                  ? declaration.slice(0, -1)
                  : declaration) + rest;
    if (isWhole && place.kind === 'statement') {
        const { end, start } = statement;
        return [{ end, start, text: whole }];
    }
    if (place.kind === 'statement') {
        const at = insertionOffset(parsed, place.node);
        return [declarationAt(source, at, () => declaration), use];
    }
    const { end, start } = outerRange(place.node);
    const { eol, indent } = layoutAt(source, start);
    const line = eol + indent + INDENT;
    const close = `${eol}${indent}}`;
    if (isWhole) {
        return [{ end, start, text: `{${line}${whole}${close}` }];
    }
    const isArrow = place.kind === 'arrow';
    const open = `{${line}${declaration}${line}${isArrow ? 'return ' : ''}`;
    const body = applyEdit(source.slice(start, end), editWithin(use, start));
    return [{ end, start, text: open + body + (isArrow ? ';' : '') + close }];
}

/** What a function to extract is written with. */
interface FunctionParts {
    name: string;
    /** Its type parameters, in angle brackets, or nothing. */
    typeParameters: string;
    params: string;
    /** Its return type after a colon, or nothing. */
    returnType: string;
    /** What stands where its code was. */
    call: string;
    /** Emit a `.sl2` top-level `const name = (...) => ...` instead of `function`. */
    constArrow?: boolean;
}

function functionAt(
    source: string,
    at: number,
    { constArrow, name, params, returnType, typeParameters }: FunctionParts,
    body: readonly string[],
): SourceEdit {
    if (constArrow) {
        return declarationAt(source, at, ({ eol, indent, startsLine }) =>
            [
                `const ${name} = ${typeParameters}(${params})${returnType} => {`,
                ...body.map((line) => (startsLine ? INDENT + line : line)),
                '};',
            ].join(startsLine ? eol + indent : ' '),
        );
    }
    return declarationAt(source, at, ({ eol, indent, startsLine }) =>
        [
            `function ${name}${typeParameters}(${params})${returnType} {`,
            ...body.map((line) => (startsLine ? INDENT + line : line)),
            '}',
        ].join(startsLine ? eol + indent : ' '),
    );
}

/** The edits that make a function of a value, whose text is `text`. */
export function functionEdits(
    parsed: ParseResult,
    value: ShorelineNode,
    statement: ShorelineNode,
    text: string,
    parts: FunctionParts,
): SourceEdit[] {
    const at = insertionOffset(parsed, statement);
    if (parts.constArrow) {
        const { name, params, returnType, typeParameters } = parts;
        return [
            declarationAt(
                parsed.source,
                at,
                () =>
                    `const ${name} = ${typeParameters}(${params})${returnType} => (${text});`,
            ),
            replacement(parsed.source, value, parts.call),
        ];
    }
    return [
        functionAt(parsed.source, at, parts, [`return ${text};`]),
        replacement(parsed.source, value, parts.call),
    ];
}

/** The edits that make a function of statements, which returns `returned`. */
export function rangeEdits(
    parsed: ParseResult,
    range: StatementRange,
    returned: string,
    parts: FunctionParts,
): SourceEdit[] {
    const { end, start, statements } = range;
    const body = [parsed.source.slice(start, end)];
    if (returned) {
        body.push(`return ${returned};`);
    }
    const at = Math.min(start, insertionOffset(parsed, statements[0]));
    return [
        functionAt(parsed.source, at, parts, body),
        { end, start, text: parts.call },
    ];
}
