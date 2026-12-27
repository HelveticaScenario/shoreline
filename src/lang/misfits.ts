import { isIdentifier, type ShorelineNode, type SourceSpan } from './ast';
import { isGlobal, rootOf } from './effects/values';
import { namePath } from './moduleNames';
import { propertyName } from './nodeQueries';
import type { ParseResult } from './parser';
import { namedValueError } from './patchSyntax';
import { buildScopes, type ScopeIndex } from './scope';
import { walkAst } from './walk';

/** Code that parses and yet cannot play as it is, or not all of it. */
export interface Misfit {
    readonly kind:
        /** An option that is in no braces. */
        | 'bare'
        /** A call of what a module or method of Shoreline's gives, no function. */
        | 'call'
        /** Where an array has a comma with no entry before it. */
        | 'hole'
        /**
         * Options that a module or method of Shoreline's has after others,
         * which are no options of it.
         */
        | 'options'
        /** An entry of an object that has another of its name before it. */
        | 'twice';
    readonly span: SourceSpan;
}

/**
 * Whether what a call calls is a module, or a method of what can be a signal. A
 * function of the patch's own or of JavaScript's can take and give anything.
 */
function isShorelines(callee: ShorelineNode, scopes: ScopeIndex): boolean {
    const root = rootOf(callee, scopes);
    const isMethod = namePath(callee).methods.length > 0;
    if (isGlobal(root, scopes)) {
        // Any other name can be of an object that the patch declares elsewhere.
        return root.name.startsWith('$');
    }
    const isOfClass =
        isIdentifier(root) && scopes.resolve(root)?.kind === 'class';
    const isOfValue = /^(?:(?:Array|Class|Object)Expression|Literal)$/.test(
        root.type,
    );
    return isMethod && !isOfClass && !isOfValue;
}

export function misfitsIn({ program, source }: ParseResult): Misfit[] {
    const found: Misfit[] = [];
    const isOfModule = (callee: ShorelineNode) =>
        isShorelines(callee, buildScopes(program));
    const add = (kind: Misfit['kind'], { end, start }: SourceSpan) =>
        found.push({ kind, span: { end, start } });
    walkAst(program, (node) => {
        const error = namedValueError(node, source);
        if (error) {
            add('bare', error);
        }
        if (node.type === 'ArrayExpression') {
            let at = node.start + 1;
            for (const entry of node.elements) {
                if (!entry) {
                    add('hole', { end: at, start: at });
                }
                at = entry?.end ?? at;
            }
        } else if (node.type === 'CallExpression') {
            const { callee, end } = node;
            const others = node.arguments
                .filter(({ type }) => type === 'ObjectExpression')
                .slice(1);
            if (others.length > 0 && isOfModule(callee)) {
                others.forEach((options) => add('options', options));
            }
            if (callee.type === 'CallExpression' && isOfModule(callee.callee)) {
                add('call', { end, start: callee.end });
            }
        } else if (node.type === 'ObjectExpression') {
            const names = new Set<string>();
            for (const entry of node.properties) {
                const name = propertyName(entry);
                if (name !== null && names.has(name)) {
                    add('twice', entry);
                } else if (name !== null) {
                    names.add(name);
                }
            }
        }
    });
    return found;
}
