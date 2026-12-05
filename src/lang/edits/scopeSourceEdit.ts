/**
 * Rewrites, inserts, or removes options (`height`, `timebase`, `range`,
 * `trigger`, `triggerSource`) in a `.scope(...)` call's config object from
 * interactive editor controls.
 */
import { clampScopeHeight } from '../../shared/dsl/scopeConstants';
import { isIdentifier, type ShorelineNode } from '../ast';
import {
    booleanLiteral,
    callArguments,
    isRewritableLiteral,
    signedNumericLiteral,
    stringLiteral,
} from '../astLiterals';
import { parseShoreline, type ParseResult } from '../parser';
import { applyEdit, diffEdit, type SourceEdit } from '../textEdit';
import { walkAst } from '../walk';
import {
    appendObjectArgument,
    appendObjectProperty,
    type CodeStyle,
} from './listEdits';
import {
    argumentList,
    assignedValue,
    elementsOf,
    findProperty,
    objectList,
    propertiesOf,
    removalSpan,
} from './nodeLists';
import { strictNode } from './strictParse';

type LiteralCheck = (node: ShorelineNode) => boolean;

interface ScopeCall {
    parsed: ParseResult;
    call: ShorelineNode;
}

/**
 * The `.scope(...)` call whose method name holds `anchor`, or starts one
 * character after it (V8 may report the column of the `.`), as the strict
 * parser reads it.
 */
function findScopeCall(source: string, anchor: number): ScopeCall | null {
    const parsed = parseShoreline(source);
    let found = null as ShorelineNode | null;
    walkAst(parsed.program, (node) => {
        if (found || anchor < node.start - 1 || anchor > node.end) {
            return false;
        }
        if (
            node.type === 'CallExpression' &&
            node.callee.type === 'MemberExpression' &&
            !node.callee.computed &&
            isIdentifier(node.callee.property) &&
            node.callee.property.name === 'scope' &&
            anchor >= node.callee.property.start - 1 &&
            anchor <= node.callee.property.end
        ) {
            found = node;
            return false;
        }
        return true;
    });
    if (!found) {
        return null;
    }
    const strict = strictNode(parsed, found);
    return strict && { call: strict.node, parsed: strict.parsed };
}

/** The call's config, when its first argument is an object literal. */
function configOf(call: ShorelineNode): ShorelineNode | null {
    const first = callArguments(call)[0];
    return first?.type === 'ObjectExpression' ? first : null;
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
    if (booleanLiteral(node) !== null || isNumber(node)) {
        return true;
    }
    if (stringLiteral(node) === 'single') {
        return true;
    }
    const [mode, volts] = elementsOf(node);
    return (
        node.type === 'ArrayExpression' &&
        elementsOf(node).length === 2 &&
        mode !== null &&
        stringLiteral(mode) === 'single' &&
        isNumber(volts)
    );
}

function isRewritableTriggerSourceLiteral(node: ShorelineNode): boolean {
    if (isRewritableLiteral(node)) {
        return true;
    }
    const [lane, channel] = elementsOf(node);
    return (
        node.type === 'ArrayExpression' &&
        elementsOf(node).length === 2 &&
        isNumber(lane) &&
        channel !== null &&
        stringLiteral(channel) !== null
    );
}

function hasComment(text: string): boolean {
    return text.includes('//') || text.includes('/*');
}

/**
 * Set `propName` to `literal` in the call's config: rewrite the value when it
 * passes `canRewrite`, append the property when absent, or write a config
 * when the call has none. Null when nothing changes or the code is not
 * literal enough to edit.
 */
function setScopeProp(
    { call, parsed }: ScopeCall,
    propName: string,
    literal: string,
    layout: CodeStyle,
    canRewrite: LiteralCheck,
): SourceEdit | null {
    const prop = `${propName}: ${literal}`;
    if (callArguments(call).length === 0) {
        return appendObjectArgument(parsed, call, prop, layout);
    }
    const config = configOf(call);
    if (!config) {
        return null;
    }
    const existing = findProperty(config, propName);
    if (!existing) {
        return appendObjectProperty(parsed, config, prop, layout);
    }
    const value = assignedValue(existing);
    if (!value || !canRewrite(value)) {
        return null;
    }
    return parsed.source.slice(value.start, value.end) === literal
        ? null
        : { end: value.end, start: value.start, text: literal };
}

/**
 * Remove `propName` from the call's config when its value passes
 * `canRewrite`. A config left empty goes with it (`.scope()`), unless it
 * holds comments.
 */
function removeScopeProp(
    { call, parsed }: ScopeCall,
    propName: string,
    canRewrite: LiteralCheck,
): SourceEdit | null {
    const { source } = parsed;
    const config = configOf(call);
    const prop = config && findProperty(config, propName);
    const value = prop && assignedValue(prop);
    if (!config || !prop || !value || !canRewrite(value)) {
        return null;
    }
    const args = argumentList(call, source);
    const leftEmpty =
        propertiesOf(config).length === 1 &&
        args?.elements.length === 1 &&
        !hasComment(
            source.slice(config.start, prop.start) +
                source.slice(prop.end, config.end),
        );
    if (args && leftEmpty) {
        return { end: args.close, start: args.open, text: '' };
    }
    const list = objectList(config, source);
    const index = list?.elements.indexOf(prop) ?? -1;
    return list && index >= 0
        ? { ...removalSpan(source, list, index), text: '' }
        : null;
}

function formatScopeNumber(v: number): string {
    if (v === 0) {
        return '0';
    }
    return String(Math.round(v * 100) / 100);
}

export type ScopeTimebaseLiteral = number | 'beat' | 'bar';

export type ScopeTriggerEditValue =
    boolean | number | 'single' | ['single', number];

export interface ScopeConfigPatch {
    timebase?: ScopeTimebaseLiteral;
    range?: [number, number];
    trigger?: ScopeTriggerEditValue;
    triggerSource?: string | null;
}

function quoteString(text: string, layout: CodeStyle): string {
    return `${layout.quote}${text}${layout.quote}`;
}

function editAt(
    source: string,
    anchor: number,
    edit: (call: ScopeCall) => SourceEdit | null,
): SourceEdit | null {
    const found = findScopeCall(source, anchor);
    return found && edit(found);
}

/**
 * The edit setting `height` on the `.scope(...)` call at `anchor`. Null when
 * the call cannot be found, already has that height, or writes its config or
 * height as anything but a literal.
 */
export function editScopeHeight(
    source: string,
    anchor: number,
    height: number,
    layout: CodeStyle,
    minHeight?: number,
    maxHeight?: number,
): SourceEdit | null {
    const literal = String(clampScopeHeight(height, minHeight, maxHeight));
    return editAt(source, anchor, (found) =>
        setScopeProp(found, 'height', literal, layout, isNumber),
    );
}

/**
 * The edit setting `timebase` on `.scope(...)` to a positive whole number of
 * milliseconds or `'beat'` / `'bar'`.
 */
export function editScopeTimebase(
    source: string,
    anchor: number,
    value: ScopeTimebaseLiteral,
    layout: CodeStyle,
): SourceEdit | null {
    let literal: string;
    if (value === 'beat' || value === 'bar') {
        literal = quoteString(value, layout);
    } else if (Number.isFinite(value) && value > 0) {
        literal = String(Math.max(1, Math.round(value)));
    } else {
        return null;
    }
    return editAt(source, anchor, (found) =>
        setScopeProp(found, 'timebase', literal, layout, isRewritableLiteral),
    );
}

/** The edit setting `range` on `.scope(...)` to `[min, max]`. */
export function editScopeRange(
    source: string,
    anchor: number,
    range: [number, number],
    layout: CodeStyle,
): SourceEdit | null {
    const [lo, hi] = range;
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
        return null;
    }
    const literal = `[${formatScopeNumber(lo)}, ${formatScopeNumber(hi)}]`;
    return editAt(source, anchor, (found) =>
        setScopeProp(found, 'range', literal, layout, isNumberPair),
    );
}

function formatTriggerLiteral(
    value: Exclude<ScopeTriggerEditValue, false>,
    layout: CodeStyle,
): string | null {
    const single = quoteString('single', layout);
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

/**
 * The edit setting `trigger` on `.scope(...)`:
 * - `true`: continuous trigger (`TRIG` at 0 V)
 * - `number`: continuous trigger at that voltage
 * - `'single'` / `['single', volts]`: single-shot trigger (`SINGLE`)
 * - `false`: `ROLL`, removing `trigger` unless `triggerSource` is present,
 *   in which case `trigger: false` overrides it.
 */
export function editScopeTrigger(
    source: string,
    anchor: number,
    value: ScopeTriggerEditValue,
    layout: CodeStyle,
): SourceEdit | null {
    if (value !== false) {
        const literal = formatTriggerLiteral(value, layout);
        return literal === null
            ? null
            : editAt(source, anchor, (found) =>
                  setScopeProp(
                      found,
                      'trigger',
                      literal,
                      layout,
                      isRewritableTriggerLiteral,
                  ),
              );
    }
    return editAt(source, anchor, (found) => {
        const config = configOf(found.call);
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

/**
 * The edit setting `triggerSource` on `.scope(...)` to `literal` (`'L'`,
 * `'R'`, `0`, `[1, 'R']`), or removing it when `literal` is null so each
 * trace triggers on its own.
 */
export function editScopeTriggerSource(
    source: string,
    anchor: number,
    literal: string | null,
    layout: CodeStyle,
): SourceEdit | null {
    if (literal === null) {
        return editAt(source, anchor, (found) =>
            removeScopeProp(
                found,
                'triggerSource',
                isRewritableTriggerSourceLiteral,
            ),
        );
    }
    const formatted =
        layout.quote === "'" ? literal : literal.replace(/'/g, layout.quote);
    return editAt(source, anchor, (found) =>
        setScopeProp(
            found,
            'triggerSource',
            formatted,
            layout,
            isRewritableTriggerSourceLiteral,
        ),
    );
}

/**
 * Apply a `ScopeConfigPatch` as one edit. Removals (`triggerSource: null`,
 * `trigger: false`) go first, so lines don't needlessly grow past
 * `printWidth` and `trigger: false` sees whether `triggerSource` remains.
 */
export function editScopeConfig(
    source: string,
    anchor: number,
    patch: ScopeConfigPatch,
    layout: CodeStyle,
): SourceEdit | null {
    let cur = source;
    const step = (edit: SourceEdit | null): void => {
        if (edit) {
            cur = applyEdit(cur, edit);
        }
    };

    if (patch.triggerSource === null) {
        step(editScopeTriggerSource(cur, anchor, null, layout));
    }
    if (patch.trigger === false) {
        step(editScopeTrigger(cur, anchor, false, layout));
    }
    if (patch.timebase !== undefined) {
        step(editScopeTimebase(cur, anchor, patch.timebase, layout));
    }
    if (patch.range !== undefined) {
        step(editScopeRange(cur, anchor, patch.range, layout));
    }
    if (patch.trigger !== undefined && patch.trigger !== false) {
        step(editScopeTrigger(cur, anchor, patch.trigger, layout));
    }
    if (patch.triggerSource !== undefined && patch.triggerSource !== null) {
        step(editScopeTriggerSource(cur, anchor, patch.triggerSource, layout));
    }
    return diffEdit(source, cur);
}
