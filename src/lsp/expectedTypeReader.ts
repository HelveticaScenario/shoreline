import { isBinaryExpression } from 'typescript-7/ast/is';
import { TypeFlags, TypeFormatFlags, type Type } from 'typescript-7/async';
import {
    GENERATED_NAMES,
    takesExpectedType,
    type LoweredResult,
} from '@shoreline/lang';
import type { CheckerContext } from './checker';
import { untypedBindings, type KeyedTypes } from './expectedTypes';
import { bindingAssignment } from './tscQuery';

/** Types that say nothing a value's own type would not. */
const UNEXPECTED_FLAGS =
    TypeFlags.AnyOrUnknown | TypeFlags.Never | TypeFlags.TypeParameter;

/**
 * `type` as a patch's lowered code can write it, with each expected type that
 * code names spelt out, or null where it cannot.
 */
async function written(
    { checker }: CheckerContext,
    type: Type | undefined,
    names: ReadonlyMap<string, string>,
): Promise<string | null> {
    if (!type || type.flags & UNEXPECTED_FLAGS) {
        return null;
    }
    const text = await checker.typeToString(
        type,
        undefined,
        TypeFormatFlags.NoTruncation,
    );
    let isWritable = !text.includes('import(');
    const spelt = text.replace(GENERATED_NAMES, (name) => {
        const named = names.get(name);
        isWritable &&= named !== undefined;
        return named ?? name;
    });
    return isWritable ? spelt : null;
}

/**
 * What the code around each `:=` with no written type expects of its value,
 * where that can be written and is not the value's own type, as in a generic
 * call that takes its type from the value.
 */
export async function readExpectedTypes(
    context: CheckerContext,
    { expectedTypeNames, validation }: LoweredResult,
): Promise<KeyedTypes> {
    const { checker } = context;
    const found = await Promise.all(
        [...untypedBindings(validation)].map(async ([key, binding]) => {
            if (!takesExpectedType(binding.node)) {
                return null;
            }
            const node = bindingAssignment(context, binding.nameEnd);
            if (!node || !isBinaryExpression(node)) {
                return null;
            }
            const [expected, own] = await Promise.all([
                checker.getContextualType(
                    node as Parameters<typeof checker.getContextualType>[0],
                ),
                checker.getTypeAtLocation(node.right),
            ]);
            const [expectedText, ownText] = await Promise.all([
                written(context, expected, expectedTypeNames),
                own &&
                    checker.typeToString(
                        own,
                        undefined,
                        TypeFormatFlags.NoTruncation,
                    ),
            ]);
            return expectedText === null || expectedText === ownText
                ? null
                : ([key, expectedText] as const);
        }),
    );
    return new Map(found.filter((entry) => entry !== null));
}
