import {
    isIdentifier,
    isNode,
    isTrackStatement,
    isValueBindingReference,
    isValueBindingStatement,
    type Identifier,
    type Program,
    type ShorelineNode,
} from './ast';
import { openNode } from './nodeBase';
import { CASTS } from './nodeQueries';
import type { ScopeIndex } from './scope';
import { walkAst } from './walk';

/** What kind of thing a name must mean where it is written. */
export type NameMeaning = 'value' | 'type' | 'namespace';

/** Where each node around a single pattern holds it. */
const INNER_PATTERN: ReadonlyMap<string, string> = new Map([
    ['AssignmentPattern', 'left'],
    ['Property', 'value'],
    ['RestElement', 'argument'],
    ['TSParameterProperty', 'parameter'],
    ...[...CASTS].map((cast) => [cast, 'expression'] as const),
]);

const PATTERN_LISTS: ReadonlyMap<string, string> = new Map([
    ['ArrayPattern', 'elements'],
    ['ObjectPattern', 'properties'],
]);

/** The names and members a binding pattern or an assignment target holds. */
function patternTargets(pattern: ShorelineNode): ShorelineNode[] {
    const targets: ShorelineNode[] = [];
    const left = [pattern];
    for (let node = left.pop(); node; node = left.pop()) {
        const inner = openNode(node)[INNER_PATTERN.get(node.type) ?? ''];
        const parts = openNode(node)[PATTERN_LISTS.get(node.type) ?? ''];
        if (isNode(inner)) {
            left.push(inner);
        } else if (Array.isArray(parts)) {
            left.push(...parts.filter(isNode).reverse());
        } else {
            targets.push(node);
        }
    }
    return targets;
}

/** Every name a binding pattern declares, or an assignment target writes. */
export function patternNames(pattern: ShorelineNode): Identifier[] {
    return patternTargets(pattern).filter(isIdentifier);
}

/** The names and members `node` itself gives a new value to. */
function writtenTargets(node: ShorelineNode): ShorelineNode[] {
    const target =
        node.type === 'AssignmentExpression' ||
        node.type === 'ForInStatement' ||
        node.type === 'ForOfStatement'
            ? node.left
            : node.type === 'UpdateExpression' ||
                (node.type === 'UnaryExpression' && node.operator === 'delete')
              ? node.argument
              : null;
    return isNode(target) ? patternTargets(target) : [];
}

/** The names `node` gives a new value to, not counting declarations. */
export function writtenNames(node: ShorelineNode): Identifier[] {
    return writtenTargets(node).filter(isIdentifier);
}

/** Whether the code gives `node`, a name or a member, a new value. */
export function isWritten(
    node: ShorelineNode,
    scopes: Pick<ScopeIndex, 'parentOf'>,
): boolean {
    let around = scopes.parentOf(node);
    while (
        around &&
        (INNER_PATTERN.has(around.type) || PATTERN_LISTS.has(around.type))
    ) {
        around = scopes.parentOf(around);
    }
    return (
        !!around &&
        (around.type === 'VariableDeclarator' && isNode(around.id)
            ? patternTargets(around.id)
            : writtenTargets(around)
        ).includes(node)
    );
}

const LABEL_OWNERS = new Set([
    'BreakStatement',
    'ContinueStatement',
    'LabeledStatement',
    'TSNamedTupleMember',
]);

/**
 * What the identifier under `key` of `parent` must mean, or null when it
 * refers to no binding: a property name, a label, or a name declared where it stands.
 */
export function nameMeaning(
    parent: ShorelineNode,
    key: string,
    parentOf: (node: ShorelineNode) => ShorelineNode | undefined,
): NameMeaning | null {
    if (key === 'key') {
        return 'computed' in parent && parent.computed ? 'value' : null;
    }
    if (key === 'label') {
        return LABEL_OWNERS.has(parent.type) ? null : 'value';
    }
    switch (parent.type) {
        case 'MemberExpression':
            return key === 'property' && !parent.computed ? null : 'value';
        case 'MetaProperty':
        case 'TSImportType':
        case 'TSNamespaceExportDeclaration':
            return null;
        case 'ClassExpression':
        case 'FunctionExpression':
        case 'InlineBindingExpression':
        case 'TSEnumMember':
        case 'TSInterfaceDeclaration':
        case 'TSModuleDeclaration':
        case 'TSTypeAliasDeclaration':
            return key === 'id' ? null : 'value';
        case 'ImportSpecifier':
            return key === 'imported' ? null : 'value';
        case 'ExportSpecifier':
            return key === 'exported' ? null : 'value';
        case 'TSTypeReference':
        case 'TSExpressionWithTypeArguments':
            return 'type';
        case 'TSImportEqualsDeclaration':
            return 'namespace';
        case 'TSQualifiedName': {
            if (key === 'right') {
                return null;
            }
            let outermost = parent;
            let owner = parentOf(outermost);
            while (owner?.type === 'TSQualifiedName') {
                outermost = owner;
                owner = parentOf(outermost);
            }
            return owner?.type === 'TSTypeQuery'
                ? 'value'
                : owner?.type === 'TSImportType'
                  ? null
                  : 'namespace';
        }
        default:
            return 'value';
    }
}

/** Every name that `program` writes, whatever it names. */
export function namesIn(program: Program): Set<string> {
    const names = new Set<string>();
    walkAst(program, (node) => {
        if (isIdentifier(node) || isValueBindingReference(node)) {
            names.add(node.name);
        } else if (isTrackStatement(node) || isValueBindingStatement(node)) {
            names.add(node.name.value);
        }
    });
    return names;
}

/** `base`, or the first of `base` with each number from `first` on, not `taken`. */
export function unusedName(
    base: string,
    taken: ReadonlySet<string>,
    separator: string,
    first: number,
): string {
    let name = base;
    for (let n = first; taken.has(name); n++) {
        name = `${base}${separator}${n}`;
    }
    return name;
}
