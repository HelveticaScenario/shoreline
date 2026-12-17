/**
 * Rewrites, inserts, or removes options (`height`, `timebase`, `range`,
 * `trigger`, `triggerSource`) in a `.scope(...)` call's config object from
 * interactive editor controls.
 */
import {
    isValidScopeRange,
    normalizeScopeTimebase,
    type ScopeTimebase,
    type ScopeTriggerConfig,
    type ScopeTriggerSource,
} from '../../shared/dsl/scopeConstants';
import { outerRange, type ShorelineNode } from '../ast';
import {
    booleanLiteral,
    isRewritableLiteral,
    signedNumericLiteral,
    stringLiteral,
} from '../astLiterals';
import type { PatchDialect } from '../dialect';
import { parseShoreline, type ParseResult } from '../parser';
import { quoteText } from '../quoteText';
import { calledName } from '../runTable/callAnchor';
import { applyEdit, diffEdit, type SourceEdit } from '../textEdit';
import { nodesAround } from '../walk';
import { addConfigProperty, configOf } from './callEdits';
import type { CodeStyle } from './listEdits';
import {
    argumentList,
    assignedValue,
    elementsOf,
    findProperty,
    objectList,
    removalSpan,
} from './nodeLists';
import { strictNode } from './strictParse';

type LiteralCheck = (node: ShorelineNode) => boolean;

interface ScopeCall {
    parsed: ParseResult;
    call: ShorelineNode;
}

export interface ScopeConfigPatch {
    height?: number;
    timebase?: ScopeTimebase;
    range?: [number, number];
    trigger?: ScopeTriggerConfig;
    triggerSource?: ScopeTriggerSource | null;
}

/**
 * The `.scope(...)` call whose method name holds `anchor`, or starts one
 * character after it (V8 may report the column of the `.`), as the strict
 * parser reads it.
 */
function findScopeCall(
    source: string,
    anchor: number,
    dialect?: PatchDialect,
): ScopeCall | null {
    const parsed = parseShoreline(source, { dialect });
    const around = nodesAround(
        parsed.program,
        { end: anchor, start: anchor },
        { touching: true },
    );
    const found = around.find(({ node }) => {
        if (
            node.type !== 'CallExpression' ||
            node.callee.type !== 'MemberExpression' ||
            node.callee.computed
        ) {
            return false;
        }
        const called = calledName(node);
        return (
            called !== null &&
            called.name === 'scope' &&
            anchor >= called.start - 1 &&
            anchor <= called.end
        );
    });
    if (!found) {
        return null;
    }
    const strict = strictNode(parsed, found.node);
    return strict && { call: strict.node, parsed: strict.parsed };
}

function isNumber(node: ShorelineNode | null): boolean {
    return node !== null && signedNumericLiteral(node) !== null;
}

function isNumberPair(node: ShorelineNode): boolean {
    const elements = elementsOf(node);
    return (
        node.type === 'ArrayExpression' &&
        elements.length === 2 &&
        elements.every(isNumber)
    );
}

function isRewritableTriggerLiteral(node: ShorelineNode): boolean {
    if (
        booleanLiteral(node) !== null ||
        isNumber(node) ||
        stringLiteral(node) === 'single'
    ) {
        return true;
    }
    const elements = elementsOf(node);
    return (
        node.type === 'ArrayExpression' &&
        elements.length === 2 &&
        elements[0] !== null &&
        stringLiteral(elements[0]) === 'single' &&
        isNumber(elements[1])
    );
}

function isRewritableTriggerSourceLiteral(node: ShorelineNode): boolean {
    if (isRewritableLiteral(node)) {
        return true;
    }
    const elements = elementsOf(node);
    return (
        node.type === 'ArrayExpression' &&
        elements.length === 2 &&
        isNumber(elements[0]) &&
        elements[1] !== null &&
        stringLiteral(elements[1]) !== null
    );
}

function setScopeProp(
    { call, parsed }: ScopeCall,
    propName: string,
    literal: string,
    layout: CodeStyle,
    canRewrite: LiteralCheck,
): SourceEdit | null {
    const config = configOf(call, 1);
    const existing = config && findProperty(config, propName);
    if (!existing) {
        return addConfigProperty(
            parsed,
            call,
            1,
            `${propName}: ${literal}`,
            layout,
        );
    }
    const value = assignedValue(existing);
    if (!value || !canRewrite(value)) {
        return null;
    }
    return parsed.source.slice(value.start, value.end) === literal
        ? null
        : { end: value.end, start: value.start, text: literal };
}

function removeScopeProp(
    { call, parsed }: ScopeCall,
    propName: string,
    canRewrite: LiteralCheck,
): SourceEdit | null {
    const { source } = parsed;
    const config = configOf(call, 1);
    const list = config && objectList(config, source);
    const prop = config && findProperty(config, propName);
    const value = prop && assignedValue(prop);
    if (!list || !prop || !value || !canRewrite(value)) {
        return null;
    }
    const index = list.elements.indexOf(prop);
    if (index < 0) {
        return null;
    }
    const span = removalSpan(source, list, index);
    const leftover =
        source.slice(list.open, span.start) +
        source.slice(span.end, list.close);
    const args = argumentList(call, source);
    if (
        list.elements.length === 1 &&
        leftover.trim() === '' &&
        args?.elements.length === 1
    ) {
        // Collapsing to `.scope()` drops everything between the parentheses,
        // so it only happens when nothing but the config object is there.
        const { end, start } = outerRange(config);
        const outside =
            source.slice(args.open, start) + source.slice(end, args.close);
        if (/^[\s,]*$/.test(outside)) {
            return { end: args.close, start: args.open, text: '' };
        }
    }
    return { ...span, text: '' };
}

function formatScopeNumber(v: number): string {
    return String(Math.round(v * 100) / 100);
}

function formatTriggerLiteral(
    value: Exclude<ScopeTriggerConfig, false>,
    layout: CodeStyle,
): string | null {
    const single = quoteText('single', layout.quote);
    if (value === 'single') {
        return single;
    }
    if (Array.isArray(value)) {
        const volts = value[1];
        if (!Number.isFinite(volts)) {
            return null;
        }
        return Math.abs(volts) < 1e-6
            ? single
            : `[${single}, ${formatScopeNumber(volts)}]`;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? formatScopeNumber(value) : null;
    }
    return 'true';
}

function formatTriggerSourceLiteral(
    source: ScopeTriggerSource,
    layout: CodeStyle,
): string {
    if (typeof source === 'string') {
        return quoteText(source, layout.quote);
    }
    if (typeof source === 'number') {
        return String(source);
    }
    return `[${source[0]}, ${quoteText(source[1], layout.quote)}]`;
}

/**
 * Apply a `ScopeConfigPatch` as one edit. Removals (`triggerSource: null`,
 * `trigger: false`) go first so lines don't needlessly grow past `printWidth`
 * and `trigger: false` sees whether `triggerSource` remains.
 */
export function editScopeConfig(
    source: string,
    anchor: number,
    patch: ScopeConfigPatch,
    layout: CodeStyle,
    dialect?: PatchDialect,
): SourceEdit | null {
    let cur = source;
    const step = (op: (found: ScopeCall) => SourceEdit | null): void => {
        const found = findScopeCall(cur, anchor, dialect);
        const edit = found && op(found);
        if (edit) {
            cur = applyEdit(cur, edit);
        }
    };

    if (patch.triggerSource === null) {
        step((found) =>
            removeScopeProp(
                found,
                'triggerSource',
                isRewritableTriggerSourceLiteral,
            ),
        );
    }
    if (patch.trigger === false) {
        step((found) => {
            const config = configOf(found.call, 1);
            return config && findProperty(config, 'triggerSource')
                ? setScopeProp(
                      found,
                      'trigger',
                      'false',
                      layout,
                      isRewritableTriggerLiteral,
                  )
                : removeScopeProp(found, 'trigger', isRewritableTriggerLiteral);
        });
    }
    if (patch.height !== undefined) {
        if (Number.isFinite(patch.height) && patch.height > 0) {
            const literal = String(Math.round(patch.height));
            step((found) =>
                setScopeProp(found, 'height', literal, layout, isNumber),
            );
        }
    }
    if (patch.timebase !== undefined) {
        const normalized = normalizeScopeTimebase(patch.timebase);
        if (normalized !== null) {
            const literal =
                typeof normalized === 'string'
                    ? quoteText(normalized, layout.quote)
                    : String(normalized);
            step((found) =>
                setScopeProp(
                    found,
                    'timebase',
                    literal,
                    layout,
                    isRewritableLiteral,
                ),
            );
        }
    }
    if (patch.range !== undefined && isValidScopeRange(patch.range)) {
        const [lo, hi] = patch.range;
        const literal = `[${formatScopeNumber(lo)}, ${formatScopeNumber(hi)}]`;
        step((found) =>
            setScopeProp(found, 'range', literal, layout, isNumberPair),
        );
    }
    if (patch.trigger !== undefined && patch.trigger !== false) {
        const literal = formatTriggerLiteral(patch.trigger, layout);
        if (literal !== null) {
            step((found) =>
                setScopeProp(
                    found,
                    'trigger',
                    literal,
                    layout,
                    isRewritableTriggerLiteral,
                ),
            );
        }
    }
    if (patch.triggerSource !== undefined && patch.triggerSource !== null) {
        const literal = formatTriggerSourceLiteral(patch.triggerSource, layout);
        step((found) =>
            setScopeProp(
                found,
                'triggerSource',
                literal,
                layout,
                isRewritableTriggerSourceLiteral,
            ),
        );
    }
    return diffEdit(source, cur);
}
