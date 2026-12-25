import {
    isNode,
    outerRange,
    type FunctionNode,
    type ShorelineNode,
} from '../ast';
import { isFunction } from '../nodeQueries';
import type { SourceEdit } from '../textEdit';

/** The functions in `value` whose parameters get their types from around it. */
function functionsTypedAround(value: ShorelineNode): FunctionNode[] {
    if (isFunction(value)) {
        return [value];
    }
    return partsTypedAround(value).flatMap((part) =>
        functionsTypedAround(part.type === 'Property' ? part.value : part),
    );
}

/** The parts of `value` whose types come from the type `value` must have. */
function partsTypedAround(value: ShorelineNode): ShorelineNode[] {
    switch (value.type) {
        case 'ArrayExpression':
            return value.elements.filter(isNode);
        case 'ConditionalExpression':
            return [value.consequent, value.alternate];
        case 'LogicalExpression':
            return [value.right];
        case 'ObjectExpression':
            return value.properties;
        default:
            return [];
    }
}

/** Whether `param` has a type written on it. */
function hasType(param: ShorelineNode): boolean {
    return 'typeAnnotation' in param && !!param.typeAnnotation;
}

/** The parameters of the functions in `value`, less the defaults they have. */
function paramsIn(
    value: ShorelineNode,
): { fn: ShorelineNode; param: ShorelineNode; typed: ShorelineNode }[] {
    return functionsTypedAround(value).flatMap((fn) =>
        fn.params.flatMap((whole) => {
            const param =
                whole.type === 'AssignmentPattern' ? whole.left : whole;
            const typed = param.type === 'RestElement' ? param.argument : param;
            return hasType(param) || hasType(typed)
                ? []
                : [{ fn, param, typed }];
        }),
    );
}

/** What holds the parameters in `value` whose types come from around it. */
export function paramsTypedAround(value: ShorelineNode): ShorelineNode[] {
    return paramsIn(value).map(({ typed }) => typed);
}

/** The edits that write the types of the parameters in `value`. */
export function paramTypeEdits(
    source: string,
    value: ShorelineNode,
    typeOf: (name: ShorelineNode) => string | null,
): SourceEdit[] {
    return paramsIn(value).flatMap(({ fn, param, typed }): SourceEdit[] => {
        const type = typeOf(typed);
        if (type === null) {
            return [];
        }
        const { end, start } = outerRange(param);
        return source.slice(fn.start, start).includes('(')
            ? [{ end, start: end, text: `: ${type}` }]
            : [
                  { end: start, start, text: '(' },
                  { end, start: end, text: `: ${type})` },
              ];
    });
}
