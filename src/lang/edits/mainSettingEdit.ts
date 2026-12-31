/**
 * Source edits behind the controls of the whole patch: the Main faders of the
 * two mixers, which set the level in `$setMainGain(...)` and the opacity in
 * `$v.setMainOpacity(...)`, and tap tempo, which sets `$setTempo(...)`.
 */
import { isNode, type ShorelineNode } from '../ast';
import { callArguments } from '../astLiterals';
import { isGlobal } from '../effects/values';
import { isFunction, memberName, unwrapAssertions } from '../nodeQueries';
import { brokenAt, parseShoreline, type ParseResult } from '../parser';
import { buildScopes, type ScopeIndex } from '../scope';
import type { SourceEdit } from '../textEdit';
import { walkAst } from '../walk';
import { formatControlValue, isNumber } from './trackSourceEdit';

/** A function that sets one number of the whole patch, each call anew. */
type MainSetting = '$setMainGain' | '$setTempo' | '$v.setMainOpacity';

/** The function that `callee` is, written from a global: `$f` or `$v.f`. */
function globalFunction(
    callee: ShorelineNode,
    scopes: ScopeIndex,
): string | null {
    const fn = unwrapAssertions(callee);
    if (fn.type !== 'MemberExpression') {
        return isGlobal(fn, scopes) ? fn.name : null;
    }
    const object = unwrapAssertions(fn.object);
    return isGlobal(object, scopes) ? `${object.name}.${memberName(fn)}` : null;
}

/** The last call of `setting` outside any function, and whether it is a
 *  statement of its own at the top of the patch. */
function lastCall(
    { program }: ParseResult,
    setting: MainSetting,
): { call: ShorelineNode; isStatement: boolean } | null {
    const scopes = buildScopes(program);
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
        if (
            node.type === 'CallExpression' &&
            globalFunction(node.callee, scopes) === setting &&
            (!last || node.start > last.call.start)
        ) {
            last = { call: node, isStatement: expressions.has(node) };
        }
    });
    return last;
}

/**
 * The edit that sets `setting`: rewrites the number in its last call outside
 * any function, or appends a new call at the end of the source. A call inside a
 * function is never the one edited: whether and when it runs is the function's
 * caller's business. Null when that call's argument is not a number
 * (something else drives it, so its control is locked), when the call is not a statement of its
 * own at the top of the patch, so whether it runs depends on a branch or loop,
 * when its statement does not parse, or when the patch gives the function's name
 * to something else.
 */
function computeMainSettingEdit(
    source: string,
    setting: MainSetting,
    value: number,
): SourceEdit | null {
    const newText = formatControlValue(value);
    const parsed = parseShoreline(source);
    const last = lastCall(parsed, setting);
    if (last) {
        const args = callArguments(last.call);
        return last.isStatement &&
            !brokenAt(parsed, last.call) &&
            args.length === 1 &&
            isNumber(args[0])
            ? { end: args[0].end, start: args[0].start, text: newText }
            : null;
    }
    const [global] = setting.split('.');
    if (buildScopes(parsed.program).root.bindings.has(global)) {
        return null;
    }
    const needsNewline = source.length > 0 && !source.endsWith('\n');
    const end = source.length;
    const text = `${needsNewline ? '\n' : ''}${setting}(${newText})\n`;
    if (parsed.recovered) {
        // Broken text at the end of the patch may take in what follows it, as
        // a comment left open does once it is closed.
        const appended = parseShoreline(`${source}${text}*/`, {
            cache: false,
        });
        const added = lastCall(appended, setting);
        if (!added?.isStatement || brokenAt(appended, added.call)) {
            return null;
        }
    }
    return { end, start: end, text };
}

/** The edit that sets the main gain, in `$setMainGain(...)`. */
export function computeSetMainGainEdit(
    source: string,
    value: number,
): SourceEdit | null {
    return computeMainSettingEdit(source, '$setMainGain', value);
}

/** The edit that sets the tempo, in `$setTempo(...)`. */
export function computeSetTempoEdit(
    source: string,
    bpm: number,
): SourceEdit | null {
    return computeMainSettingEdit(source, '$setTempo', bpm);
}

/** The edit that sets the opacity of the whole picture, in
 *  `$v.setMainOpacity(...)`. */
export function computeSetMainOpacityEdit(
    source: string,
    value: number,
): SourceEdit | null {
    return computeMainSettingEdit(source, '$v.setMainOpacity', value);
}
