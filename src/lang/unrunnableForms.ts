import {
    isIdentifier,
    isNode,
    type ClassNode,
    type MethodDefinition,
    type PropertyDefinition,
    type ShorelineDiagnostic,
    type ShorelineNode,
    type SourceSpan,
    type TSModuleDeclaration,
} from './ast';
import { diagnostic } from './diagnostics';
import { COMMENT } from './edits/sourceText';
import { isClass, isFunction, isPattern, writtenType } from './nodeQueries';
import { openNode } from './nodeBase';
import type { ParseResult } from './parser';
import { redeclaredNames } from './redeclarations';
import { walkAst, type Enter } from './walk';

type Path = Parameters<Enter>[3];

interface Refusal extends SourceSpan {
    message: string;
}

const TRIVIA = `(?:\\s|${COMMENT})`;
const MODULE_KEYWORD = new RegExp(`^((?:declare${TRIVIA}+)?)(module)?`);
const STATIC_BLOCK = new RegExp(`^static${TRIVIA}*\\{`);

const isConstructor = (node: ShorelineNode | undefined) =>
    node?.type === 'MethodDefinition' && node.kind === 'constructor';

function moduleRefusal(
    node: TSModuleDeclaration,
    parent: ShorelineNode | null,
    source: string,
): Refusal | null {
    const [, before, keyword] = MODULE_KEYWORD.exec(
        source.slice(node.start, node.id.start),
    )!;
    // The rest of a dotted name is a namespace in the first one.
    if (!keyword || parent?.type === 'TSModuleDeclaration') {
        return null;
    }
    const start = node.start + before.length;
    const at = { end: start + keyword.length, start };
    if (isIdentifier(node.id)) {
        return { ...at, message: 'Write `namespace` in place of `module`.' };
    }
    return node.declare
        ? null
        : { ...at, message: 'A module with a name in quotes needs `declare`.' };
}

/** Why a member's modifiers, name and type do not go together. */
function memberRefusal(
    node: MethodDefinition | PropertyDefinition,
    owner: ClassNode | null,
): string | null {
    if (node.type === 'PropertyDefinition') {
        return !node.declare
            ? node.accessor && !openNode(node).abstract && !owner?.declare
                ? 'A patch cannot use `accessor`.'
                : null
            : node.accessor
              ? '`accessor` and `declare` do not go together.'
              : node.key.type === 'PrivateIdentifier'
                ? '`declare` does not go before a private name.'
                : null;
    }
    if (openNode(node).accessor) {
        return '`accessor` only works on a property.';
    }
    if (
        node.static &&
        !node.computed &&
        isIdentifier(node.key) &&
        node.key.name === 'constructor'
    ) {
        return 'A constructor cannot be `static`.';
    }
    if (isConstructor(node) && openNode(node).override) {
        return 'A constructor cannot be `override`.';
    }
    if (isConstructor(node) && node.value.returnType) {
        return 'A constructor has no return type.';
    }
    return owner?.declare && node.value.type === 'FunctionExpression'
        ? 'A method of a declared class cannot have a body.'
        : null;
}

function parameterRefusal(param: ShorelineNode, index: number): string | null {
    if (isIdentifier(param)) {
        return index > 0 && param.name === 'this'
            ? '`this` has to be the first parameter.'
            : null;
    }
    if (param.type === 'RestElement') {
        return openNode(param).optional
            ? 'A rest parameter cannot be optional.'
            : null;
    }
    const value =
        param.type === 'TSParameterProperty' ? param.parameter : param;
    return value.type === 'AssignmentPattern' &&
        isIdentifier(value.left) &&
        openNode(value.left).optional
        ? 'A parameter with a default is optional without its `?`.'
        : null;
}

/**
 * The grammar errors about `node` that do not keep it from running, as the
 * compiler drops the modifiers they are about.
 */
function harmlessErrors(node: ShorelineNode): RegExp | null {
    switch (node.type) {
        case 'MethodDefinition':
            return node.value.async || node.value.generator
                ? /^Class methods cannot have the 'declare'/
                : null;
        case 'PropertyDefinition':
            return node.accessor
                ? /^(Abstract methods can only|Property '.*' cannot have an initializer)/
                : null;
        case 'TSIndexSignature':
            return /^Index signatures cannot have the 'declare'/;
        default:
            return null;
    }
}

/** Where the body or value of a member starts, if it has one. */
function headEnd(node: ShorelineNode): number {
    const { value } = openNode(node);
    return isNode(value) ? value.start : node.end;
}

/** Why `node` cannot run, if it is of a form to refuse. */
function refusal(
    node: ShorelineNode,
    parent: ShorelineNode | null,
    path: Path,
    source: string,
): Refusal | null {
    const of = (message: string | null, { end, start }: SourceSpan = node) =>
        message === null ? null : { end, message, start };
    if (isFunction(node)) {
        for (const [i, param] of node.params.entries()) {
            const message = parameterRefusal(param, i);
            if (message !== null) {
                return of(message, param);
            }
        }
    }
    switch (node.type) {
        case 'Decorator':
            return of('A patch cannot use decorators.');
        case 'ExportNamedDeclaration':
            return parent?.type === 'TSModuleBlock' &&
                !node.declaration &&
                !node.source
                ? of('A namespace can only export names it declares.')
                : null;
        case 'ForInStatement':
        case 'ForOfStatement': {
            const { left } = node;
            const written =
                left.type === 'VariableDeclaration'
                    ? openNode(left.declarations[0].id).typeAnnotation
                    : null;
            const type = isNode(written) ? writtenType(written) : null;
            return type
                ? of('The variable of a `for` loop cannot have a type.', type)
                : null;
        }
        case 'MethodDefinition':
        case 'PropertyDefinition': {
            const owner = path.at(-2)?.node;
            return of(
                memberRefusal(node, owner && isClass(owner) ? owner : null),
                { end: node.key.end, start: node.start },
            );
        }
        case 'StaticBlock':
            return STATIC_BLOCK.test(source.slice(node.start))
                ? null
                : of('A static block has no modifiers.');
        case 'TSExportAssignment':
            return of('A namespace cannot use `export =`.');
        case 'TSInterfaceDeclaration':
            return openNode(node).abstract
                ? of('An interface cannot be `abstract`.', node.id)
                : null;
        case 'TSModuleDeclaration':
            return moduleRefusal(node, parent, source);
        case 'TSParameterProperty': {
            const { parameter } = node;
            const name =
                parameter.type === 'AssignmentPattern'
                    ? parameter.left
                    : parameter;
            return isPattern(name)
                ? of('A parameter property needs one name.')
                : parent?.type === 'FunctionExpression' &&
                    isConstructor(path.at(-2)?.node)
                  ? null
                  : of(
                        'A parameter property only works in a constructor with a body.',
                    );
        }
        default:
            return null;
    }
}

/**
 * The errors of a patch that parses and compiles, though it breaks a rule that
 * neither the compiler nor the run reports clearly.
 */
export function unrunnableForms({
    grammarErrors,
    program,
    source,
}: ParseResult): ShorelineDiagnostic[] {
    const found: Refusal[] = [];
    let errors = grammarErrors;
    walkAst(program, (node, parent, _key, path) => {
        const harmless = harmlessErrors(node);
        if (harmless) {
            errors = errors.filter(
                ({ message, pos }) =>
                    pos < node.start ||
                    pos >= headEnd(node) ||
                    !harmless.test(message),
            );
        }
        const refused = refusal(node, parent, path, source);
        if (refused) {
            found.push(refused);
            return false;
        }
        // What a declaration declares is not compiled.
        return !(node.type === 'TSModuleDeclaration' && node.declare);
    });
    found.push(
        ...redeclaredNames(program).map(({ end, name, start }) => ({
            end,
            message: `Identifier '${name}' has already been declared`,
            start,
        })),
        ...errors.map(({ message, pos }) => ({
            end: pos + /^(?:[\w.]+|.)/s.exec(source.slice(pos))![0].length,
            message,
            start: pos,
        })),
    );
    return found.map((at) => diagnostic('SYNTAX', at, at.message));
}
