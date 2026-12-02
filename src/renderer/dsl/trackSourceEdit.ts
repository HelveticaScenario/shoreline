/**
 * Source edits behind the mixer's controls: mute/solo prefixes, `.track(...)`
 * gain/pan options, and `$setMainGain(...)`, powered directly by `@shoreline/lang`.
 */
import {
    isIdentifier,
    isNode,
    isTrackStatement,
    negatableNumber,
    parseShoreline,
    parseTrackLabel,
    propertyName,
    walkAst,
    withTrackState,
    type ParseResult,
    type ShorelineNode,
    type TrackState,
} from '@shoreline/lang';
import {
    callParens,
    closingCharStart,
    commasAroundElement,
} from './listEditUtils';

export interface TrackSourceEdit {
    start: number;
    end: number;
    text: string;
    dropsTrack?: true;
}

export type LiteralCheck = (node: ShorelineNode) => boolean;

export const isNumber: LiteralCheck = (node) => negatableNumber(node) !== null;

/**
 * The span that removes `element` from its parent list along with one separator.
 */
export function removalSpan(
    element: ShorelineNode,
    container: ShorelineNode,
    elements: readonly ShorelineNode[],
    source: string,
): { start: number; end: number } {
    const closeChar = container.type === 'ArrayExpression' ? ']' : '}';
    const close =
        closingCharStart(container, source, closeChar) ?? container.end;
    const { before, after } = commasAroundElement(
        source,
        container.start + 1,
        close,
        elements,
        element,
    );
    const start = element.start;
    const tail = after ? after.end : element.end;
    const lineStart = source.lastIndexOf('\n', start - 1) + 1;
    const lineEnd = source.indexOf('\n', tail);
    if (
        lineEnd >= 0 &&
        /^\s*$/.test(source.slice(lineStart, start)) &&
        /^\s*(\/\/[^\n]*)?$/.test(source.slice(tail, lineEnd))
    ) {
        return { end: lineEnd + 1, start: lineStart };
    }
    const blank = (i: number) => source[i] === ' ' || source[i] === '\t';
    if (after) {
        let end = after.end;
        while (blank(end)) {
            end++;
        }
        let from = start;
        if (source[end] === '\n' || source[end] === '\r') {
            while (blank(from - 1)) {
                from--;
            }
        }
        return { end, start: from };
    }
    return {
        end: element.end,
        start: before ? before.start : start,
    };
}

interface MatchedTrack {
    labelRaw: string;
    labelStart: number;
    labelEnd: number;
    expression: ShorelineNode;
}

function trackAt(
    parsed: ParseResult,
    anchor: number,
    name: string,
): MatchedTrack | undefined {
    for (const stmt of parsed.program.body) {
        if (isTrackStatement(stmt)) {
            if (
                stmt.label.start <= anchor &&
                anchor <= stmt.label.end &&
                stmt.name.value === name
            ) {
                return {
                    expression: stmt.body,
                    labelEnd: stmt.label.end,
                    labelRaw: stmt.label.raw,
                    labelStart: stmt.label.start,
                };
            }
        } else if (
            stmt.type === 'LabeledStatement' &&
            isIdentifier(stmt.label)
        ) {
            if (
                stmt.label.start <= anchor &&
                anchor <= stmt.label.end &&
                isNode(stmt.body) &&
                stmt.body.type === 'ExpressionStatement' &&
                isNode(stmt.body.expression)
            ) {
                const parsedLabel = parseTrackLabel(stmt.label.name);
                if (!('error' in parsedLabel) && parsedLabel.name === name) {
                    return {
                        expression: stmt.body.expression,
                        labelEnd: stmt.label.end,
                        labelRaw: stmt.label.name,
                        labelStart: stmt.label.start,
                    };
                }
            }
        }
    }
    return undefined;
}

export function computeTrackStateEdit(
    source: string,
    anchor: number,
    name: string,
    state: TrackState,
): TrackSourceEdit | null {
    const parsed = parseShoreline(source, { recover: true });
    const found = trackAt(parsed, anchor, name);
    if (!found) {
        return null;
    }
    const text = withTrackState(found.labelRaw, state);
    return text === found.labelRaw
        ? null
        : { end: found.labelEnd, start: found.labelStart, text };
}

function withoutScopes(expression: ShorelineNode): {
    target: ShorelineNode;
    hasOuterScope: boolean;
} {
    let e = expression;
    let hasOuterScope = false;
    while (
        e.type === 'CallExpression' &&
        isNode(e.callee) &&
        e.callee.type === 'MemberExpression' &&
        !e.callee.computed &&
        isIdentifier(e.callee.property) &&
        e.callee.property.name === 'scope' &&
        isNode(e.callee.object)
    ) {
        e = e.callee.object;
        hasOuterScope = true;
    }
    return { hasOuterScope, target: e };
}

function isTrackCall(e: ShorelineNode): boolean {
    return (
        e.type === 'CallExpression' &&
        isNode(e.callee) &&
        e.callee.type === 'MemberExpression' &&
        !e.callee.computed &&
        isIdentifier(e.callee.property) &&
        e.callee.property.name === 'track'
    );
}

const CHAINABLE_TYPES = new Set([
    'CallExpression',
    'MemberExpression',
    'ChainExpression',
    'Identifier',
    'TaggedTemplateExpression',
    'ArrayExpression',
]);

function chainable(e: ShorelineNode, source: string): boolean {
    return (
        CHAINABLE_TYPES.has(e.type) ||
        (source[e.start] === '(' && source[e.end - 1] === ')')
    );
}

export function formatControlValue(value: number): string {
    return String(Number(value.toPrecision(4)));
}

export function computeTrackOptionsEdit(
    source: string,
    anchor: number,
    name: string,
    fromTrack: boolean,
    inCall: (
        parsed: ParseResult,
        call: ShorelineNode,
        chainedAfter: boolean,
    ) => TrackSourceEdit | null,
    appended: string | null,
): TrackSourceEdit | null {
    const parsed = parseShoreline(source, { recover: true });
    const found = trackAt(parsed, anchor, name);
    if (!found) {
        return null;
    }
    const { expression } = found;
    const { target, hasOuterScope } = withoutScopes(expression);
    if (isTrackCall(target)) {
        return inCall(parsed, target, hasOuterScope);
    }
    if (appended === null || fromTrack) {
        return null;
    }
    const call = `.track({ ${appended} })`;
    if (chainable(expression, source)) {
        return { end: expression.end, start: expression.end, text: call };
    }
    return {
        end: expression.end,
        start: expression.start,
        text: `(${source.slice(expression.start, expression.end)})${call}`,
    };
}

export function computeTrackOptionEdit(
    source: string,
    anchor: number,
    name: string,
    prop: 'gain' | 'pan',
    value: number | null,
    fromTrack: boolean,
): TrackSourceEdit | null {
    const newText = value === null ? null : formatControlValue(value);
    return computeTrackOptionsEdit(
        source,
        anchor,
        name,
        fromTrack,
        (parsed, call, chainedAfter) =>
            trackOptionEdit(
                parsed,
                call,
                prop,
                newText,
                isNumber,
                chainedAfter,
            ),
        newText === null ? null : `${prop}: ${newText}`,
    );
}

const FUNCTION_TYPES = new Set([
    'FunctionDeclaration',
    'FunctionExpression',
    'ArrowFunctionExpression',
]);

export function computeSetMainGainEdit(
    source: string,
    value: number,
): TrackSourceEdit | null {
    const newText = formatControlValue(value);
    const parsed = parseShoreline(source, { recover: true });
    let last: { call: ShorelineNode; topLevelStmt: boolean } | undefined;

    walkAst(parsed.program, (node, parent) => {
        if (FUNCTION_TYPES.has(node.type)) {
            return false;
        }
        if (
            node.type === 'CallExpression' &&
            isIdentifier(node.callee) &&
            node.callee.name === '$setMainGain'
        ) {
            const topLevelStmt =
                parent?.type === 'ExpressionStatement' &&
                parsed.program.body.includes(parent);
            if (!last || node.start > last.call.start) {
                last = { call: node, topLevelStmt };
            }
        }
    });

    if (last) {
        const args = Array.isArray(last.call.arguments)
            ? last.call.arguments.filter((a): a is ShorelineNode => isNode(a))
            : [];
        const arg = args[0];
        if (
            !last.topLevelStmt ||
            !callParens(last.call, source) ||
            args.length !== 1 ||
            !arg ||
            !isNumber(arg)
        ) {
            return null;
        }
        return { end: arg.end, start: arg.start, text: newText };
    }

    const needsNewline = source.length > 0 && !source.endsWith('\n');
    return {
        end: source.length,
        start: source.length,
        text: `${needsNewline ? '\n' : ''}$setMainGain(${newText})\n`,
    };
}

export function findProperty(
    obj: ShorelineNode,
    prop: string,
): ShorelineNode | null {
    const props = Array.isArray(obj.properties)
        ? obj.properties.filter((p): p is ShorelineNode => isNode(p))
        : [];
    return props.findLast((p) => propertyName(p) === prop) ?? null;
}

export function trackOptionEdit(
    parsed: ParseResult,
    call: ShorelineNode,
    prop: string,
    newText: string | null,
    editable: LiteralCheck,
    chainedAfter = false,
): TrackSourceEdit | null {
    const source = parsed.source;
    const bounds = callParens(call, source);
    const args = Array.isArray(call.arguments)
        ? call.arguments.filter((a): a is ShorelineNode => isNode(a))
        : [];
    if (!bounds || args.length > 1) {
        return null;
    }
    const { open, close } = bounds;
    const options = args[0];
    if (options !== undefined && options.type !== 'ObjectExpression') {
        return null;
    }

    if (newText !== null) {
        if (!options) {
            return { end: close, start: open, text: `{ ${prop}: ${newText} }` };
        }
        const objClose = closingCharStart(options, source, '}');
        if (objClose === null) {
            return null;
        }
        const existing = findProperty(options, prop);
        if (existing) {
            if (
                existing.type !== 'Property' ||
                existing.shorthand ||
                existing.kind !== 'init' ||
                !isNode(existing.value) ||
                !editable(existing.value)
            ) {
                return null;
            }
            return {
                end: existing.value.end,
                start: existing.value.start,
                text: newText,
            };
        }
        const props = Array.isArray(options.properties)
            ? options.properties.filter((p): p is ShorelineNode => isNode(p))
            : [];
        const last = props.at(-1);
        if (!last) {
            return {
                end: objClose + 1,
                start: options.start,
                text: `{ ${prop}: ${newText} }`,
            };
        }
        const trailing = commasAroundElement(
            source,
            options.start + 1,
            objClose,
            props,
            last,
        ).after;
        const at = trailing ? trailing.end : last.end;
        return {
            end: at,
            start: at,
            text: `${trailing ? '' : ','} ${prop}: ${newText}`,
        };
    }

    // Remove the property
    if (!options) {
        return null;
    }
    const objClose = closingCharStart(options, source, '}');
    const existing = objClose === null ? null : findProperty(options, prop);
    if (
        objClose === null ||
        !existing ||
        existing.type !== 'Property' ||
        existing.shorthand ||
        existing.kind !== 'init' ||
        !isNode(existing.value) ||
        !editable(existing.value)
    ) {
        return null;
    }
    const props = Array.isArray(options.properties)
        ? options.properties.filter((p): p is ShorelineNode => isNode(p))
        : [];
    if (props.some((p) => p !== existing && propertyName(p) === prop)) {
        return null;
    }
    const span = removalSpan(existing, options, props, source);
    const leftover =
        source.slice(options.start + 1, span.start) +
        source.slice(span.end, objClose);
    if (props.length === 1 && leftover.trim() === '') {
        if (
            !chainedAfter &&
            isNode(call.callee) &&
            isNode(call.callee.object)
        ) {
            return {
                dropsTrack: true,
                end: call.end,
                start: call.callee.object.end,
                text: '',
            };
        }
        return { end: close, start: open, text: '' };
    }
    return { ...span, text: '' };
}
