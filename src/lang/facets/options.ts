import type {
    ObjectExpression,
    Program,
    Property,
    ShorelineNode,
} from '../ast';
import { evaluate } from '../effects/effects';
import { PatchFacts } from '../effects/patchFacts';
import { oncePer } from '../oncePer';
import { buildScopes } from '../scope';
import { walkAst } from '../walk';
import { unwindChain } from './chain';
import { takesOptions, type FacetParamResolver } from './params';
import { isSimpleObject, propertyKeyName } from './syntax';

type SimpleObject = ObjectExpression & { properties: Property[] };

/** The entries of an object by name, in the order they are written. */
export function entriesByName(obj: SimpleObject): Map<string, Property> {
    const props = obj.properties as Property[];
    return new Map(props.map((prop) => [propertyKeyName(prop)!, prop]));
}

/**
 * The options objects around `offset` of calls that play the same whatever
 * order their entries are in.
 */
export function optionsAround(
    root: ShorelineNode,
    offset: number,
    paramsOf: FacetParamResolver,
): SimpleObject[] {
    const found: SimpleObject[] = [];
    walkAst(root, (node) => {
        if (offset < node.start || node.end < offset) {
            return false;
        }
        if (node.type === 'CallExpression') {
            const { head, tail } = unwindChain(node, paramsOf);
            const step = tail.at(-1) ?? head;
            const params = 'params' in step ? step.params : [];
            const options = node.arguments.find(
                (arg, i) =>
                    arg.start <= offset &&
                    offset <= arg.end &&
                    takesOptions(params, i),
            );
            if (options && isSimpleObject(options)) {
                found.push(options);
            }
        }
    });
    return found;
}

const factsOf = oncePer(
    (program: Program) => new PatchFacts(program, buildScopes(program)),
);

/**
 * The entries of an object in a patch that have to run in the order they are
 * in, by name: those that change something, and those that read something that
 * code can change. There are none unless one of them changes something.
 */
export function orderedEntries(program: Program, obj: SimpleObject): string[] {
    const facts = factsOf(program);
    const entries = [...entriesByName(obj)].map(([name, { value }]) => {
        const { effects } = evaluate([value], facts);
        const isChange = effects.has('binds') || effects.has('changes');
        return {
            isChange: isChange || facts.readsNamesInText,
            isRead: effects.has('members') || effects.has('names'),
            name,
        };
    });
    return entries.some(({ isChange }) => isChange)
        ? entries.flatMap(({ isChange, isRead, name }) =>
              isChange || isRead ? [name] : [],
          )
        : [];
}
