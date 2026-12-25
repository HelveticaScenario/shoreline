import {
    givenName,
    isNode,
    slotPath,
    type ScopeIndex,
    type ShorelineNode,
} from '@shoreline/lang';
import { asLiteral } from './callNodes';
import { wrapChoices, type ParamLiteral } from './controlChoices';
import { replacement, type ControlFix } from './controlFix';
import { hintedRef, type ParamRef } from './paramRefs';
import type { ResolvedCall } from './resolvedCall';
import { liftText, singleLiteralSignal } from './swapFixes';

/** The start of a wrap choice's title, before the control it names. */
const WRAP_TITLE_HEAD = /^(?:Wrap '[^']*' in|Replace '[^']*' with) /;

/** The cursor in a patch, and what is known about the calls around it. */
export interface LiteralTarget {
    source: string;
    cursor: number;
    /** The nodes the cursor is in or beside, innermost first. */
    atCursor: readonly ShorelineNode[];
    scopes: ScopeIndex;
    resolved: ReadonlyMap<ShorelineNode, ResolvedCall>;
    /** Gives a label no control in the patch has. */
    label: (base: string) => string;
    quote: string;
}

/** Fixes that put a control in place of a literal of the patch. */
export class LiteralFixes {
    constructor(private readonly target: LiteralTarget) {}

    /**
     * Fixes replacing the literal at the cursor, or the `$c`/`$signal`
     * holding one: a literal in any slot, or the value of an option member
     * whose key the cursor is on.
     */
    all(): ControlFix[] {
        const { atCursor, scopes, source } = this.target;
        for (const node of atCursor) {
            const parent = scopes.parentOf(node);
            const fixes = this.replacing(
                node,
                singleLiteralSignal(node, source, scopes) ? node : parent,
            );
            if (fixes) {
                return fixes;
            }
        }
        const member = atCursor.find((node) => node.type === 'Property');
        return member && isNode(member.value)
            ? (this.replacing(member.value) ?? [])
            : [];
    }

    /** Fixes replacing the literal `node`, or the call `lift` holding one. */
    private replacing(
        node: ShorelineNode,
        lift: ShorelineNode | null = node,
    ): ControlFix[] | null {
        const consumed = this.consumed(lift);
        if (consumed) {
            return consumed;
        }
        const literal = asLiteral(node, this.target.source);
        const param = literal && this.slotOf(node)?.param;
        return param ? this.wraps(node, literal, param) : null;
    }

    private hasCursor({ end, start }: ShorelineNode): boolean {
        return start <= this.target.cursor && this.target.cursor <= end;
    }

    /**
     * Fixes replacing `node` as the value of `param` with a control set to
     * `literal`: the literal itself, or a `$c`/`$signal` holding just it.
     */
    private wraps(
        node: ShorelineNode,
        literal: ParamLiteral,
        param: ParamRef,
    ): ControlFix[] {
        const { label, quote } = this.target;
        const onLiteral = this.hasCursor(node);
        const consumed =
            node.type === 'CallExpression'
                ? `Replace ${liftText(node, literal)} with `
                : null;
        return wrapChoices(param.label, literal, param.spec, label, quote).map(
            ({ preferred, text, title }) =>
                replacement(
                    node,
                    text,
                    consumed
                        ? title.replace(WRAP_TITLE_HEAD, () => consumed)
                        : title,
                    onLiteral && preferred,
                ),
        );
    }

    /**
     * The slot `node` fills in an argument of a call of the DSL. Its param is
     * null when no control drives it.
     */
    private slotOf(node: ShorelineNode): { param: ParamRef | null } | null {
        const { resolved, scopes } = this.target;
        const slot = slotPath(node, scopes);
        const call = slot && resolved.get(slot.call);
        return call ? { param: call.slot(slot.index, slot.path) } : null;
    }

    /**
     * Fixes replacing `node`, when it is a `$c`/`$signal` call holding just a
     * literal with the cursor on it or on the key it is the value of; null
     * when a control cannot stand in for it. In a call's slot the control
     * takes that slot's param, and replaces the call only where a literal
     * there would get a control. Elsewhere it takes the call's own value
     * param, or a generic 0–5 control where that offers none (`$signal` takes
     * audio), named after what the call is the value of.
     */
    private consumed(node: ShorelineNode | null): ControlFix[] | null {
        const { resolved, scopes, source } = this.target;
        const lift = node && singleLiteralSignal(node, source, scopes);
        if (!lift) {
            return null;
        }
        const { call, literal } = lift;
        const slot = this.slotOf(call);
        if (slot) {
            const fixes = slot.param
                ? this.wraps(call, literal, slot.param)
                : [];
            return fixes.length > 0 ? fixes : null;
        }
        const name = givenName(call, scopes) ?? 'value';
        const own = resolved.get(call)?.argParam(0);
        const fixes = own
            ? this.wraps(call, literal, { ...own, label: name })
            : [];
        return fixes.length > 0
            ? fixes
            : this.wraps(call, literal, hintedRef(name, {}));
    }
}
