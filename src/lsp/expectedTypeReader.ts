import type { Node, TypeNode } from 'typescript-7/ast';
import {
    isAsExpression,
    isBinaryExpression,
    isCallExpression,
    isConditionalExpression,
    isIdentifier,
    isNewExpression,
    isParenthesizedExpression,
    isSatisfiesExpression,
    isTypeAssertion,
} from 'typescript-7/ast/is';
import { TypeFlags, TypeFormatFlags, type Type } from 'typescript-7/async';
import {
    declaredTypes,
    GENERATED_NAMES,
    SL_BIND_FN,
    takesExpectedType,
} from '@shoreline/lang';
import type { CheckerContext } from './checker';
import type { OpenDocumentState } from './documentStore';
import { untypedBindings, type KeyedTypes } from './expectedTypes';
import { bindingAssignment } from './tscQuery';

/** Types that say nothing a value's own type would not. */
const UNEXPECTED_FLAGS =
    TypeFlags.AnyOrUnknown | TypeFlags.Never | TypeFlags.TypeParameter;

const WHOLE = TypeFormatFlags.NoTruncation;

/** What a read of a patch's expected types finds. */
export interface ReadExpectedTypes {
    types: KeyedTypes;
    /** Types that, written, mean another type where the patch declares them. */
    refused: KeyedTypes;
    /** The keys of types that a read of them declared has yet to check. */
    unchecked: ReadonlySet<string>;
    /** Whether declaring `types` leaves what the next read finds the same. */
    isSettled: boolean;
}

/** `typeof x` and `NS.T`, which can name a value or namespace of the patch. */
const QUALIFIED = /typeof |[\w$]\.[A-Za-z_$]/;

/** Whether `text` may name a type the patch declares, which can shadow one. */
function mayNameOwn(text: string, own: ReadonlySet<string>): boolean {
    return (
        QUALIFIED.test(text) ||
        (text.match(/[\w$]+/g) ?? []).some((word) => own.has(word))
    );
}

/**
 * `text` with each expected type that a patch's lowered code names spelt out,
 * or null where it names another generated name.
 */
function spelt(
    text: string,
    names: ReadonlyMap<string, string>,
): string | null {
    let isWritable = !text.includes('import(');
    const out = text.replace(GENERATED_NAMES, (name) => {
        const named = names.get(name);
        isWritable &&= named !== undefined;
        return named ?? name;
    });
    return isWritable ? out : null;
}

/** `type` as a patch's lowered code can write it, or null where it cannot. */
async function written(
    { checker }: CheckerContext,
    type: Type | undefined,
    names: ReadonlyMap<string, string>,
): Promise<string | null> {
    if (!type || type.flags & UNEXPECTED_FLAGS) {
        return null;
    }
    return spelt(await checker.typeToString(type, undefined, WHOLE), names);
}

/**
 * Whether the alias that `place` names, declared in the patch, is the type it
 * was written from. A name in it can mean another type where it is declared,
 * or nothing, so the two must print alike and be assignable both ways.
 */
async function isSameType(
    { checker }: CheckerContext,
    expected: Type,
    place: TypeNode,
    names: ReadonlyMap<string, string>,
): Promise<boolean> {
    const declared = await checker.getTypeFromTypeNode(place);
    if (declared.id === expected.id) {
        return true;
    }
    const flags = WHOLE | TypeFormatFlags.InTypeAlias;
    const [a, b, isWider, isNarrower] = await Promise.all([
        checker.typeToString(expected, undefined, flags),
        checker.typeToString(declared, undefined, flags),
        checker.isTypeAssignableTo(expected, declared),
        checker.isTypeAssignableTo(declared, expected),
    ]);
    const same = spelt(a, names);
    return isWider && isNarrower && same !== null && same === spelt(b, names);
}

/** Passes on the type around them to the value inside, unchecked or not. */
function passesOn(node: Node, inner: Node): boolean {
    return (
        isParenthesizedExpression(node) ||
        isConditionalExpression(node) ||
        isBinaryExpression(node) ||
        (isSatisfiesExpression(node) && node.expression === inner) ||
        (isCallExpression(node) &&
            isIdentifier(node.expression) &&
            node.expression.text === SL_BIND_FN)
    );
}

/**
 * Whether the value of `assignment` is asserted to be a type, which an
 * assertion never checks it against.
 */
function isAsserted(assignment: Node): boolean {
    let inner = assignment;
    let at = assignment.parent;
    while (at && passesOn(at, inner)) {
        inner = at;
        at = at.parent;
    }
    return !!at && (isAsExpression(at) || isTypeAssertion(at));
}

/** Whether `node` is a call that a patch writes, not one lowering adds. */
function isWrittenCall(node: Node): boolean {
    return (
        isNewExpression(node) ||
        (isCallExpression(node) &&
            !(
                isIdentifier(node.expression) &&
                node.expression.text === SL_BIND_FN
            ))
    );
}

/** The call that `assignment` is an argument of, or is inside one of. */
function callAround(assignment: Node): Node | null {
    let at = assignment.parent;
    while (at && !isWrittenCall(at)) {
        at = at.parent;
    }
    return at ?? null;
}

/** The type that `assignment`'s value is lowered to satisfy, if any. */
function satisfiedType(assignment: Node): TypeNode | null {
    if (!isBinaryExpression(assignment)) {
        return null;
    }
    const { right } = assignment;
    const [value] = isCallExpression(right) ? right.arguments : [];
    return value && isSatisfiesExpression(value) ? value.type : null;
}

/**
 * What the code around each `:=` with no written type expects of its value,
 * where that can be written and is not the value's own type, as in a generic
 * call that takes its type from the value. A type already declared is kept
 * only where it is the type it was written from.
 */
export async function readExpectedTypes(
    context: CheckerContext,
    { expected: declared, lowered, parsed, refused }: OpenDocumentState,
): Promise<ReadExpectedTypes> {
    const { checker } = context;
    const names = lowered.expectedTypeNames;
    const ownTypes = new Set(
        declaredTypes(parsed.program).map(({ name }) => name),
    );
    const bindings = untypedBindings(lowered.validation);
    const calls = new Map<string, Node | null>();
    const found = await Promise.all(
        [...bindings].map(async ([key, binding]) => {
            if (!takesExpectedType(binding.node)) {
                return null;
            }
            const node = bindingAssignment(context, binding.nameEnd);
            if (!node || !isBinaryExpression(node)) {
                return null;
            }
            calls.set(key, callAround(node));
            if (isAsserted(node)) {
                return null;
            }
            const [expected, own] = await Promise.all([
                checker.getContextualType(
                    node as Parameters<typeof checker.getContextualType>[0],
                ),
                checker.getTypeAtLocation(node.right),
            ]);
            const [text, ownText] = await Promise.all([
                written(context, expected, names),
                own && checker.typeToString(own, undefined, WHOLE),
            ]);
            if (text === null || text === ownText) {
                return null;
            }
            if (refused.get(key) === text) {
                return { isChecked: true, isRefused: true, key, text };
            }
            if (!mayNameOwn(text, ownTypes)) {
                return { isChecked: true, isRefused: false, key, text };
            }
            const place = satisfiedType(node);
            const isChecked = declared.get(key) === text && place !== null;
            const isRefused =
                isChecked &&
                !(await isSameType(context, expected!, place, names));
            return { isChecked, isRefused, key, text };
        }),
    );
    const types = new Map<string, string>();
    const read = {
        isSettled: true,
        refused: new Map<string, string>(),
        types,
        unchecked: new Set<string>(),
    };
    for (const one of found) {
        if (!one) {
            continue;
        }
        (one.isRefused ? read.refused : types).set(one.key, one.text);
        if (!one.isChecked) {
            read.unchecked.add(one.key);
        }
    }
    const changed = [...bindings].filter(
        ([key]) => types.get(key) !== declared.get(key),
    );
    // A type given to a value sets what the `:=` names inside it expect, and
    // can change what a call infers for the others it is given with.
    const isNested = changed.some(([, { node: outer }]) =>
        [...bindings.values()].some(
            ({ node }) =>
                node !== outer &&
                node.start >= outer.start &&
                node.end <= outer.end,
        ),
    );
    const sharesCall = changed.some(([key]) => {
        const call = calls.get(key);
        return (
            !!call &&
            [...calls].some(
                ([other, around]) => other !== key && around === call,
            )
        );
    });
    read.isSettled = read.unchecked.size === 0 && !isNested && !sharesCall;
    return read;
}
