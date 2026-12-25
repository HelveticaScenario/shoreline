import {
    appendArgument,
    appendObjectArgument,
    appendObjectProperty,
    booleanLiteral,
    isField,
    isIdentifier,
    propertiesOf,
    propertyName,
    type CodeStyle,
    type ListEdit,
    type ParseResult,
    type ShorelineNode,
    propertyKey,
    unusedName,
    writtenArguments,
} from '@shoreline/lang';
import { asLiteral } from './callNodes';
import { addAllChoice, addChoices } from './controlChoices';
import type { ControlFix } from './controlFix';
import type { ParamRef } from './paramRefs';
import type { ResolvedCall } from './resolvedCall';

const ADD_ALL_TITLE = 'Add controls for all unset params';

/** A call new params go into, with the labels already in use. */
export interface AddTarget {
    parsed: ParseResult;
    call: ShorelineNode;
    resolved: ResolvedCall;
    taken: ReadonlySet<string>;
    layout: CodeStyle;
}

/** Where a call can take new params without moving those it has. */
interface AddSlots {
    /** The option object the call already passes. */
    obj: ShorelineNode | null;
    /** Unset option members with a known default, by key. */
    members: [string, ParamRef][];
}

/**
 * A control for each unset signal param with a known default that goes in the
 * option object or is the next argument, then one fix that adds them all, when
 * there is more than one.
 */
export function addFixes(target: AddTarget): ControlFix[] {
    const { call, layout, parsed, resolved, taken } = target;
    const args = writtenArguments(call);
    // A spread argument may fill any slot, so none counts as open.
    if (args.some((a) => a.type === 'SpreadElement')) {
        return [];
    }
    const slots = addSlots(target, args);
    const label = (base: string) => unusedName(base, taken, ' ', 2);
    const fixes: ControlFix[] = [];
    /** `edit` appends an element, with the control `controlAt` into it. */
    const push = (
        title: string,
        control: string,
        edit: ListEdit | null,
        controlAt: number,
    ): void => {
        if (edit) {
            fixes.push(addFix(title, edit, controlAt, control.length));
        }
    };

    for (const [key, param] of slots.members) {
        const prefix = `${propertyKey(key, layout.quote)}: `;
        for (const choice of addChoices(
            param.label,
            param.spec,
            label,
            layout.quote,
        )) {
            const prop = prefix + choice.text;
            const edit = slots.obj
                ? appendObjectProperty(parsed, slots.obj, prop, layout)
                : appendObjectArgument(parsed, call, prop, layout);
            push(choice.title, choice.text, edit, prefix.length);
        }
    }

    if (!slots.obj) {
        const next = resolved.argParam(args.length);
        if (next?.knownDefault && !resolved.options(args.length)) {
            for (const choice of addChoices(
                next.label,
                next.spec,
                label,
                layout.quote,
            )) {
                const edit = appendArgument(parsed, call, choice.text);
                push(choice.title, choice.text, edit, 0);
            }
        }
    }

    const all = addAllFix(target, args.length, slots);
    return all ? [...fixes, all] : fixes;
}

/**
 * Every unset param at once: the open positional slots, then the option
 * members those leave unset. Null when fewer than two can be added.
 */
function addAllFix(
    { call, layout, parsed, resolved, taken }: AddTarget,
    argCount: number,
    slots: AddSlots,
): ControlFix | null {
    const { quote } = layout;
    const used = new Set(taken);
    const label = (base: string): string => {
        const unique = unusedName(base, used, ' ', 2);
        used.add(unique);
        return unique;
    };

    const positionals: string[] = [];
    let count = argCount;
    let { members } = slots;
    if (!slots.obj) {
        // A rest param resolves at every index, so the run stops at a param
        // it has already filled.
        const filled = new Set<string>();
        while (true) {
            const param = resolved.argParam(count);
            if (
                !param?.knownDefault ||
                resolved.options(count) ||
                filled.has(param.label)
            ) {
                break;
            }
            const choice = addAllChoice(param.label, param.spec, label, quote);
            if (!choice) {
                break;
            }
            filled.add(param.label);
            positionals.push(choice.text);
            count++;
        }
        if (count > argCount) {
            const set = resolved.positionalNames(count);
            members = optionMembers(resolved, count, null).filter(
                ([key]) => !set.has(key),
            );
        }
    }

    const props: string[] = [];
    let lastControl = positionals.at(-1) ?? '';
    for (const [key, param] of members) {
        const choice = addAllChoice(param.label, param.spec, label, quote);
        if (choice) {
            props.push(`${propertyKey(key, quote)}: ${choice.text}`);
            lastControl = choice.text;
        }
    }
    if (positionals.length + props.length < 2) {
        return null;
    }

    // The new elements go in as one; formatting the fix lays them out. The
    // last control ends `controlsEnd` into the element.
    const joinedProps = props.join(', ');
    let edit: ListEdit | null;
    let controlsEnd: number;
    if (slots.obj) {
        edit = appendObjectProperty(parsed, slots.obj, joinedProps, layout);
        controlsEnd = joinedProps.length;
    } else {
        const pad = layout.bracketSpacing ? ' ' : '';
        const elements =
            props.length > 0
                ? [...positionals, `{${pad}${joinedProps}${pad}}`]
                : positionals;
        const text = elements.join(', ');
        edit = appendArgument(parsed, call, text);
        controlsEnd =
            props.length > 0 ? text.length - 1 - pad.length : text.length;
    }
    return (
        edit && {
            ...addFix(
                ADD_ALL_TITLE,
                edit,
                controlsEnd - lastControl.length,
                lastControl.length,
            ),
            unlaid: true,
        }
    );
}

function addFix(
    title: string,
    edit: ListEdit,
    controlAt: number,
    controlLength: number,
): ControlFix {
    const start = edit.elementOffset + controlAt;
    return {
        caretOffset: start + controlLength,
        controlOffset: start,
        end: edit.end,
        start: edit.start,
        text: edit.text,
        title,
    };
}

/** The call's option object and its unset members. */
function addSlots(
    { parsed, resolved }: AddTarget,
    args: readonly ShorelineNode[],
): AddSlots {
    const optionsIndex = args.findIndex(
        (a, i) => a.type === 'ObjectExpression' && resolved.options(i),
    );
    const obj = args[optionsIndex] ?? null;
    // An option argument that is some other expression (a variable, a call),
    // or an object with a spread, computed key, method or accessor, may
    // already set any member.
    const opaque =
        !properties(obj).every(isField) ||
        args.some(
            (a, i) =>
                resolved.options(i) &&
                a.type !== 'ObjectExpression' &&
                !asLiteral(a, parsed.source) &&
                booleanLiteral(a) === null &&
                !(a.type === 'Literal' && a.value === null),
        );
    if (opaque) {
        return { members: [], obj };
    }
    const supplied = resolved.positionalNames(args.length);
    return {
        members: optionMembers(
            resolved,
            obj ? optionsIndex : args.length,
            obj,
        ).filter(([key]) => !supplied.has(key)),
        obj,
    };
}

/**
 * The option members argument `index` takes that `obj` doesn't set and a
 * control can add at a known default.
 */
function optionMembers(
    resolved: ResolvedCall,
    index: number,
    obj: ShorelineNode | null,
): [string, ParamRef][] {
    const set = new Set(properties(obj).filter(isField).map(propertyName));
    const open: [string, ParamRef][] = [];
    for (const [key, param] of resolved.options(index) ?? []) {
        if (param?.knownDefault && !set.has(key)) {
            open.push([key, param]);
        }
    }
    return open;
}

/** The members of `obj`. Broken text can leave a value without its key. */
function properties(obj: ShorelineNode | null): ShorelineNode[] {
    const members = obj ? propertiesOf(obj) : [];
    return members.filter(
        (member) =>
            member.type !== 'Property' ||
            !member.shorthand ||
            isIdentifier(member.key),
    );
}
