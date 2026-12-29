/**
 * Uses of names that the globals, `$v` and pictures lack, as a label does what
 * they are for.
 */
import {
    isIdentifier,
    type Identifier,
    type Program,
    type ShorelineNode,
    type SourceSpan,
} from './ast';
import { isGlobal } from './effects/values';
import { HeldValues } from './heldValues';
import { keyName, memberName } from './nodeQueries';
import { oncePer } from './oncePer';
import type { ScopeIndex } from './scope';
import { trackKindOf } from './trackKinds';
import { MISSING_MEMBERS } from './videoErrors';
import { walkAst } from './walk';

/** A name read from a value: `value.name`, or `name` in `{ name } = value`. */
interface NameRead {
    from: ShorelineNode;
    key: ShorelineNode;
    name: string | null;
}

/** The names that `node` itself reads from a value. */
function namesReadBy(node: ShorelineNode): NameRead[] {
    if (node.type === 'MemberExpression') {
        const { object, property } = node;
        return [{ from: object, key: property, name: memberName(node) }];
    }
    const [pattern, from] =
        node.type === 'VariableDeclarator'
            ? [node.id, node.init]
            : node.type === 'AssignmentExpression'
              ? [node.left, node.right]
              : [];
    if (pattern?.type !== 'ObjectPattern' || !from) {
        return [];
    }
    return pattern.properties.flatMap((part) =>
        part.type === 'Property'
            ? [{ from, key: part.key, name: keyName(part.key, part.computed) }]
            : [],
    );
}

/** The uses of the globals that {@link MISSING_MEMBERS} names. */
export const missingGlobals = oncePer((scopes: ScopeIndex): Identifier[] => {
    const found: Identifier[] = [];
    walkAst(scopes.root.node, (node) => {
        if (
            isIdentifier(node) &&
            MISSING_MEMBERS.global.has(node.name) &&
            scopes.meaningOf(node) === 'value' &&
            isGlobal(node, scopes)
        ) {
            found.push(node);
        }
    });
    return found;
});

/**
 * The uses of a name in {@link MISSING_MEMBERS}, where the patch shows that it is
 * not the patch's own, or that it is read from `$v` or from a picture.
 */
export function missingMemberErrors(
    program: Program,
    scopes: ScopeIndex,
): (SourceSpan & { message: string; name: string })[] {
    const values = new HeldValues(scopes);
    const errors: (SourceSpan & { message: string; name: string })[] =
        missingGlobals(scopes).map(({ end, name, start }) => ({
            end,
            message: MISSING_MEMBERS.global.get(name)!,
            name,
            start,
        }));
    walkAst(program, (node) => {
        for (const { from, key, name } of namesReadBy(node)) {
            if (name === null) {
                continue;
            }
            const ofLibrary = MISSING_MEMBERS.$v.get(name);
            const ofPicture = MISSING_MEMBERS.picture.get(name);
            const message =
                ofLibrary && values.globalAt(values.valueOf(from)) === '$v'
                    ? ofLibrary
                    : ofPicture && trackKindOf(from, scopes) === 'video'
                      ? ofPicture
                      : null;
            if (message) {
                errors.push({ end: key.end, message, name, start: key.start });
            }
        }
    });
    return errors;
}
