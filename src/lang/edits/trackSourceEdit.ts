/**
 * Source edits behind the mixer's controls: a track's mute and solo buttons
 * rewrite its label's prefix, its gain fader and pan knob the options of its
 * `.track(...)`, and the master fader the `$setMainGain(...)` level.
 *
 * A track is found at its label's anchor, an offset within the label that the
 * playing patch's label had when it ran, moved along with the user's edits
 * since, and must still carry the track's name there. Each function returns
 * one text edit, or null when the source has no editable form for it; the
 * caller then applies only the live graph update.
 */
import {
    isIdentifier,
    isNode,
    isTrackStatement,
    isValueBindingStatement,
    outerRange,
    type MemberExpression,
    type ShorelineNode,
    type TrackStatement,
} from '../ast';
import { callArguments, negatableNumber } from '../astLiterals';
import type { PatchDialect } from '../dialect';
import {
    isFunction,
    memberName,
    propertyName,
    unwrapAssertions,
    unwrapExpression,
} from '../nodeQueries';
import { numberText } from '../quoteText';
import { brokenAt, parseShoreline, type ParseResult } from '../parser';
import { namesIn, unusedName } from '../scopeNames';
import { withTrackState, type TrackState } from '../trackLabels';
import { walkAst } from '../walk';
import {
    argumentList,
    assignedValue,
    findProperty,
    objectList,
    removalSpan,
    type NodeList,
} from './nodeLists';
import type { SourceEdit } from '../textEdit';
import {
    appendObjectArgument,
    appendObjectProperty,
    type CodeStyle,
    objectText,
} from './listEdits';
import { strictTrackValue, type ParsedNode } from './strictParse';

export interface TrackSourceEdit extends SourceEdit {
    /** Whether the edit removes the label's own `.track(...)`, after which
     *  the label's value is no longer a track. */
    dropsTrack?: true;
}

/** Whether `node` is a literal an option's value may be rewritten from. */
type LiteralCheck = (node: ShorelineNode) => boolean;

export const isNumber: LiteralCheck = (node) => negatableNumber(node) !== null;

/** The track `name` whose label holds `anchor`: text typed at the label's
 *  start, such as a prefix, moves the anchor inside it. */
function trackAt(
    parsed: ParseResult,
    anchor: number,
    name: string,
): TrackStatement | undefined {
    return parsed.program.body.find(
        (statement): statement is TrackStatement =>
            isTrackStatement(statement) &&
            statement.label.start <= anchor &&
            anchor <= statement.label.end &&
            statement.name.value === name,
    );
}

/** The edit that gives track `name` the label prefix of `state`. */
export function computeTrackStateEdit(
    source: string,
    anchor: number,
    name: string,
    state: TrackState,
    dialect?: PatchDialect,
): TrackSourceEdit | null {
    const track = trackAt(parseShoreline(source, { dialect }), anchor, name);
    if (!track) {
        return null;
    }
    const { end, raw, start } = track.label;
    const text = withTrackState(raw, state);
    return text === raw ? null : { end, start, text };
}

/** The member `e` calls, under casts, as in `x.method(...)` and
 *  `x['method'](...)`. */
function calledMember(e: ShorelineNode): MemberExpression | null {
    const callee =
        e.type === 'CallExpression' ? unwrapAssertions(e.callee) : null;
    return callee?.type === 'MemberExpression' ? callee : null;
}

/** Whether the call `e` may be of a `track` that no edit can reach: a member
 *  whose name is worked out, or one a `:=` names, which runs without the
 *  value it is read off. */
function mayCallTrack(e: ShorelineNode): boolean {
    const callee =
        e.type === 'CallExpression' ? unwrapAssertions(e.callee) : null;
    const read = callee && unwrapExpression(callee);
    return (
        read?.type === 'MemberExpression' &&
        (read !== callee || memberName(read) === null)
    );
}

/** The expression the `.method(...)` call `e` is made on, or null for any
 *  other expression. */
function receiverOf(e: ShorelineNode, method: string): ShorelineNode | null {
    const member = calledMember(e);
    return member && memberName(member) === method ? member.object : null;
}

/** A track's `.track(...)` call. */
export interface TrackCall extends ParsedNode {
    /** Whether a `.scope(...)` chains on it. */
    scoped: boolean;
}

/** What `expression` is before any `.scope(...)` chained on it. */
function unscoped(expression: ShorelineNode): Omit<TrackCall, 'parsed'> {
    let node = unwrapAssertions(expression);
    let scoped = false;
    while (true) {
        const scopedSignal = receiverOf(node, 'scope');
        if (!scopedSignal) {
            return { node, scoped };
        }
        node = unwrapAssertions(scopedSignal);
        scoped = true;
    }
}

/** The `.track(...)` call `expression` ends with, before any `.scope(...)`. */
export function trackCallOf(
    expression: ShorelineNode,
): Omit<TrackCall, 'parsed'> | null {
    const found = unscoped(expression);
    return receiverOf(found.node, 'track') ? found : null;
}

const CHAINABLE_TYPES = new Set([
    'ArrayExpression',
    'BlockExpression',
    'CallExpression',
    'ChainExpression',
    'Identifier',
    'MemberExpression',
    'TaggedTemplateExpression',
    'ValueBindingReference',
]);

/** Whether `.name` can be written straight after `e`. */
export function canChain(e: ShorelineNode): boolean {
    return CHAINABLE_TYPES.has(e.type) || e.extra?.parenStart !== undefined;
}

/** A mixer control's value as the source writes it. */
export function formatControlValue(value: number): string {
    return numberText(value, 4);
}

/**
 * The edit to the options of track `name`: `inCall` edits the `.track(...)`
 * its label's expression ends with; without one, `appended` is the option
 * text of a `.track(...)` appended to that expression, or null to edit
 * nothing. `fromTrack` says the label's value was a `.track(...)` made
 * elsewhere, such as in a helper, which this edits nothing of.
 */
export function computeTrackOptionsEdit(
    source: string,
    anchor: number,
    name: string,
    fromTrack: boolean,
    inCall: (call: TrackCall) => TrackSourceEdit | null,
    appended: string | null,
    style: CodeStyle,
    dialect?: PatchDialect,
): TrackSourceEdit | null {
    const parsed = parseShoreline(source, { dialect });
    const track = trackAt(parsed, anchor, name);
    const value = track && strictTrackValue(parsed, track);
    if (!value) {
        return null;
    }
    const trackCall = trackCallOf(value.node);
    if (trackCall) {
        return inCall({ ...trackCall, parsed: value.parsed });
    }
    if (
        appended === null ||
        fromTrack ||
        mayCallTrack(unscoped(value.node).node)
    ) {
        return null;
    }
    // After any scopes, which keep drawing the signal they drew.
    const call = `.track(${objectText([appended], style)})`;
    const { end, start } = outerRange(value.node);
    return canChain(value.node)
        ? { end, start: end, text: call }
        : { end, start, text: `(${source.slice(start, end)})${call}` };
}

/**
 * The edit that sets (`value` a number) or removes (`value` null) option
 * `prop` of track `name`, as `computeTrackOptionsEdit` places it.
 */
export function computeTrackOptionEdit(
    source: string,
    anchor: number,
    name: string,
    prop: 'gain' | 'pan',
    value: number | null,
    fromTrack: boolean,
    style: CodeStyle,
    dialect?: PatchDialect,
): TrackSourceEdit | null {
    const newText = value === null ? null : formatControlValue(value);
    return computeTrackOptionsEdit(
        source,
        anchor,
        name,
        fromTrack,
        (call) => trackOptionEdit(call, prop, newText, isNumber, style),
        newText === null ? null : `${prop}: ${newText}`,
        style,
        dialect,
    );
}

/** The last `$setMainGain(...)` outside any function, and whether it is a
 *  statement of its own at the top of the patch. */
function lastMainGain({
    program,
}: ParseResult): { call: ShorelineNode; isStatement: boolean } | null {
    let last: { call: ShorelineNode; isStatement: boolean } | null = null;
    const statements = new Set<ShorelineNode>(program.body);
    const expressions = new Set<ShorelineNode>();
    walkAst(program, (node) => {
        if (isFunction(node)) {
            return false;
        }
        if (
            node.type === 'ExpressionStatement' &&
            statements.has(node) &&
            isNode(node.expression)
        ) {
            expressions.add(unwrapAssertions(node.expression));
        }
        if (isValueBindingStatement(node) && statements.has(node)) {
            const body = unwrapAssertions(node.body);
            expressions.add(body);
            if (body.type === 'BlockExpression') {
                for (const stmt of body.body) {
                    if (
                        stmt.type === 'ExpressionStatement' &&
                        isNode(stmt.expression)
                    ) {
                        expressions.add(unwrapAssertions(stmt.expression));
                    }
                }
            }
        }
        if (
            node.type === 'CallExpression' &&
            isIdentifier(node.callee) &&
            node.callee.name === '$setMainGain' &&
            (!last || node.start > last.call.start)
        ) {
            last = { call: node, isStatement: expressions.has(node) };
        }
    });
    return last;
}

/**
 * The edit that sets the main gain: rewrites the number in the last
 * `$setMainGain(...)` outside any function, or appends a new call at the end
 * of the source. A call inside a function is never the one edited: whether
 * and when it runs is the function's caller's business. Null when that call's
 * argument is not a number (signal-driven: the fader is locked), when the
 * call is not a statement of its own at the top of the patch, so whether it
 * runs depends on a branch or loop, or when its statement does not parse.
 */
export function computeSetMainGainEdit(
    source: string,
    value: number,
    dialect?: PatchDialect,
): TrackSourceEdit | null {
    const newText = formatControlValue(value);
    const parsed = parseShoreline(source, { dialect });
    const last = lastMainGain(parsed);
    if (last) {
        const args = callArguments(last.call);
        return last.isStatement &&
            !brokenAt(parsed, last.call) &&
            args.length === 1 &&
            isNumber(args[0])
            ? { end: args[0].end, start: args[0].start, text: newText }
            : null;
    }
    const needsNewline = source.length > 0 && !source.endsWith('\n');
    const end = source.length;
    const prefix =
        dialect === 'sl2'
            ? `~${unusedName('mainGain', namesIn(parsed.program), '', 1)}: `
            : '';
    const text = `${needsNewline ? '\n' : ''}${prefix}$setMainGain(${newText})\n`;
    if (parsed.recovered) {
        // Broken text at the end of the patch may take in what follows it.
        const appended = parseShoreline(source + text, {
            cache: false,
            dialect,
        });
        const added = lastMainGain(appended);
        if (!added?.isStatement || brokenAt(appended, added.call)) {
            return null;
        }
    }
    return { end, start: end, text };
}

/** The `.track(...)` call's arguments and the options object it passes, or
 *  null when it is not one the mixer edits. */
export function trackOptionsOf({
    node,
    parsed,
}: TrackCall): { list: NodeList; options: ShorelineNode | null } | null {
    const list = argumentList(node, parsed.source);
    if (!list || list.elements.length > 1) {
        return null;
    }
    const options = list.elements.at(0) ?? null;
    return options && options.type !== 'ObjectExpression'
        ? null
        : { list, options };
}

function setOption(
    { node: call, parsed }: TrackCall,
    options: ShorelineNode | null,
    prop: string,
    newText: string,
    editable: LiteralCheck,
    style: CodeStyle,
): TrackSourceEdit | null {
    const option = `${prop}: ${newText}`;
    if (!options) {
        return appendObjectArgument(parsed, call, option, style);
    }
    const existing = findProperty(options, prop);
    if (existing) {
        const value = assignedValue(existing);
        return value && editable(value)
            ? { end: value.end, start: value.start, text: newText }
            : null;
    }
    return appendObjectProperty(parsed, options, option, style);
}

function removeOption(
    { node: call, parsed: { source }, scoped }: TrackCall,
    { close, open }: NodeList,
    options: ShorelineNode,
    prop: string,
    editable: LiteralCheck,
): TrackSourceEdit | null {
    const list = objectList(options, source);
    const existing = findProperty(options, prop);
    const value = existing && assignedValue(existing);
    if (!list || !existing || !value || !editable(value)) {
        return null;
    }
    // Removing one of a repeated key would leave an earlier one in force.
    if (list.elements.filter((p) => propertyName(p) === prop).length > 1) {
        return null;
    }
    const span = removalSpan(source, list, list.elements.indexOf(existing));
    const leftover =
        source.slice(list.open, span.start) +
        source.slice(span.end, list.close);
    if (list.elements.length > 1 || leftover.trim() !== '') {
        return { ...span, text: '' };
    }
    const receiver = receiverOf(call, 'track');
    if (!receiver || scoped) {
        return { end: close, start: open, text: '' };
    }
    const { end, start } = outerRange(receiver);
    return {
        dropsTrack: true,
        end: call.end,
        // Parentheses around the method open before the receiver.
        ...(start === call.start
            ? { start: end, text: '' }
            : { start: call.start, text: source.slice(start, end) }),
    };
}

/**
 * The edit to option `prop` of the `.track(...)` call `call`: `newText` its
 * new value, or null to remove it. An existing value is rewritten or removed
 * only when `editable` accepts it.
 */
export function trackOptionEdit(
    call: TrackCall,
    prop: string,
    newText: string | null,
    editable: LiteralCheck,
    style: CodeStyle,
): TrackSourceEdit | null {
    const found = trackOptionsOf(call);
    if (!found) {
        return null;
    }
    const { list, options } = found;
    if (newText !== null) {
        return setOption(call, options, prop, newText, editable, style);
    }
    return options && removeOption(call, list, options, prop, editable);
}
