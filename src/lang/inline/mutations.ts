import type {
    CallExpression,
    Program,
    ShorelineNode,
    TaggedTemplateExpression,
} from '../ast';
import { givenBy } from '../effects/givenValues';
import { HARMLESS_GLOBALS } from '../effects/methods';
import type { PatchFacts } from '../effects/patchFacts';
import { argumentsOf, calleeOf, isGlobal } from '../effects/values';
import { isFunction, memberName } from '../nodeQueries';
import { isWritten } from '../scopeNames';
import { walkAst } from '../walk';

/** Whether the call `node` may change an object, beside in the patch's code. */
function mayChangeObjects(
    node: CallExpression | TaggedTemplateExpression,
    facts: PatchFacts,
    moduleWords: ReadonlySet<string>,
): boolean {
    const { kinds } = facts;
    const callee = calleeOf(node)!;
    if (kinds.functionAt(callee)) {
        return false;
    }
    const name = memberName(callee);
    const isHarmless =
        kinds.isSafeCallee(callee) ||
        (callee.type === 'MemberExpression' &&
            ((name !== null && name !== 'add' && moduleWords.has(name)) ||
                (isGlobal(callee.object, facts.scopes) &&
                    HARMLESS_GLOBALS.has(callee.object.name))));
    return (
        !isHarmless ||
        argumentsOf(node).some(
            (arg, i) =>
                !isFunction(arg) &&
                kinds.mayCall(node, i) &&
                givenBy(arg, facts, kinds, true).effects.has('changes'),
        )
    );
}

/**
 * Everywhere in the patch that may change what is in an object. `moduleWords`
 * holds the words in the names of modules.
 */
export function mutations(
    program: Program,
    facts: PatchFacts,
    moduleWords: ReadonlySet<string>,
): ShorelineNode[] {
    const found: ShorelineNode[] = [];
    walkAst(program, (node) => {
        if (
            node.type === 'MemberExpression'
                ? isWritten(node, facts.scopes)
                : node.type === 'CallExpression' ||
                    node.type === 'TaggedTemplateExpression'
                  ? mayChangeObjects(node, facts, moduleWords)
                  : false
        ) {
            found.push(node);
        }
    });
    return found;
}
