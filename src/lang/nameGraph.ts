import {
    isIdentifier,
    isInlineBindingExpression,
    isNode,
    isTrackStatement,
    type Identifier,
    type Program,
    type ShorelineNode,
    type TrackStatement,
} from './ast';
import { dotMember } from './nodeQueries';
import type { Binding, ScopeIndex } from './scope';
import { writtenNames } from './scopeNames';
import { walkAst } from './walk';

/** A name of the patch, or text that a name's type can come from. */
export type GraphNode = Binding | ShorelineNode;

/** The text each name's type can come from, and the names each text reads. */
export type NameGraph = ReadonlyMap<GraphNode, ReadonlySet<GraphNode>>;

const DECIDING_NODE = /(?:Declaration|Declarator|Statement)$/;
const LOOP_OVER_VALUES = /^For(?:In|Of)Statement$/;

/** The text around a declared name that decides what the name is. */
function declarationAround(
    name: ShorelineNode,
    scopes: ScopeIndex,
): ShorelineNode | null {
    let node = scopes.parentOf(name);
    while (
        node &&
        !isInlineBindingExpression(node) &&
        !DECIDING_NODE.test(node.type)
    ) {
        node = scopes.parentOf(node);
    }
    if (isTrackStatement(node)) {
        return node.body;
    }
    if (node?.type !== 'VariableDeclarator' || isNode(node.init)) {
        return node;
    }
    const list = scopes.parentOf(node);
    const loop = list && scopes.parentOf(list);
    return loop && LOOP_OVER_VALUES.test(loop.type) && 'right' in loop
        ? loop.right
        : node;
}

const GROWING_METHODS = new Set(['push', 'unshift']);

/** The list that `node` adds a value to, whose type can come from the value. */
function grownList(node: ShorelineNode): Identifier | null {
    const target =
        node.type === 'AssignmentExpression'
            ? node.left
            : node.type === 'CallExpression'
              ? node.callee
              : null;
    if (target?.type !== 'MemberExpression' || !isIdentifier(target.object)) {
        return null;
    }
    const grows =
        node.type === 'AssignmentExpression'
            ? target.computed
            : GROWING_METHODS.has(dotMember(target)?.name ?? '');
    return grows ? target.object : null;
}

const COMPARISONS = new Set(['==', '!=', '===', '!==', 'in', 'instanceof']);

/** What `node` compares, and the text it is compared with. */
function comparisonIn(
    node: ShorelineNode,
): { compared: ShorelineNode; texts: ShorelineNode[] } | null {
    if (
        node.type === 'BinaryExpression' &&
        COMPARISONS.has(String(node.operator))
    ) {
        return { compared: node, texts: [node] };
    }
    if (node.type === 'SwitchStatement') {
        const tests = node.cases.map(({ test }) => test);
        return { compared: node.discriminant, texts: tests.filter(isNode) };
    }
    return null;
}

const TYPE_USES = new Set(['TSExpressionWithTypeArguments', 'TSTypeReference']);

/**
 * Every name in the patch and what the checker may read to tell its type: its
 * declaration, what it is set to, what is added to it and what it is compared
 * with.
 */
export function nameGraph(
    program: Program,
    tracks: readonly TrackStatement[],
    scopes: ScopeIndex,
): NameGraph {
    const graph = new Map<GraphNode, Set<GraphNode>>();
    const types = new Map<string, ShorelineNode[]>();
    walkAst(program, (node) => {
        if (
            node.type === 'TSInterfaceDeclaration' ||
            node.type === 'TSTypeAliasDeclaration'
        ) {
            const { name } = node.id;
            types.set(name, [...(types.get(name) ?? []), node]);
        }
    });

    const readsOf = (node: ShorelineNode, parent: ShorelineNode | null) => {
        if (!isIdentifier(node)) {
            return [];
        }
        const binding = scopes.resolve(node);
        return binding
            ? [binding]
            : parent && TYPE_USES.has(parent.type)
              ? (types.get(node.name) ?? [])
              : [];
    };
    const addText = (text: ShorelineNode): void => {
        if (graph.has(text)) {
            return;
        }
        const names = new Set<GraphNode>();
        graph.set(text, names);
        walkAst(text, (node, parent) => {
            readsOf(node, parent).forEach((read) => names.add(read));
        });
    };
    const addTo = (binding: Binding, text: ShorelineNode): void => {
        addText(text);
        const texts = graph.get(binding) ?? new Set();
        graph.set(binding, texts.add(text));
    };
    const addToName = (name: Identifier, text: ShorelineNode): void => {
        const binding = scopes.resolve(name);
        if (binding) {
            addTo(binding, text);
        }
    };

    for (const declarations of types.values()) {
        declarations.forEach(addText);
    }
    for (const { body, name } of tracks) {
        const binding = scopes.root.bindings.get(name.value);
        if (binding) {
            addTo(binding, body);
        }
    }
    const declared = new Set<Binding>();
    walkAst(program, (node) => {
        const binding = isIdentifier(node) && scopes.resolve(node);
        if (binding && !declared.has(binding)) {
            declared.add(binding);
            for (const name of scopes.declarationsOf(binding)) {
                const text = declarationAround(name, scopes);
                if (text) {
                    addTo(binding, text);
                }
            }
        }
        const value =
            node.type === 'AssignmentExpression'
                ? node
                : 'right' in node
                  ? node.right
                  : null;
        if (value) {
            writtenNames(node).forEach((name) => addToName(name, value));
        }
        const list = grownList(node);
        if (list) {
            addToName(list, node);
        }
        const comparison = comparisonIn(node);
        for (const text of comparison?.texts ?? []) {
            walkAst(comparison!.compared, (inner) => {
                if (isIdentifier(inner)) {
                    addToName(inner, text);
                }
            });
        }
    });
    return graph;
}

/**
 * The cycle that each node in one is part of: the nodes that can be reached
 * from it and lead back to it. `without` are left out of the graph.
 */
export function cyclesIn(
    graph: NameGraph,
    without: ReadonlySet<GraphNode>,
): ReadonlyMap<GraphNode, ReadonlySet<GraphNode>> {
    const cycles = new Map<GraphNode, ReadonlySet<GraphNode>>();
    /** When each node was found, and the earliest open one it leads to. */
    const found = new Map<GraphNode, number>();
    const earliest = new Map<GraphNode, number>();
    const open: GraphNode[] = [];
    const isOpen = new Set<GraphNode>();
    const path: { node: GraphNode; next: Iterator<GraphNode> }[] = [];

    const enter = (node: GraphNode): void => {
        earliest.set(node, found.size);
        found.set(node, found.size);
        open.push(node);
        isOpen.add(node);
        path.push({ next: (graph.get(node) ?? []).values(), node });
    };
    const leadsTo = (node: GraphNode, order: number): void => {
        earliest.set(node, Math.min(earliest.get(node)!, order));
    };

    for (const start of graph.keys()) {
        if (!found.has(start) && !without.has(start)) {
            enter(start);
        }
        for (let step = path.at(-1); step; step = path.at(-1)) {
            const { next, node } = step;
            const { done, value } = next.next();
            if (!done) {
                if (without.has(value)) {
                    continue;
                }
                if (!found.has(value)) {
                    enter(value);
                } else if (isOpen.has(value)) {
                    leadsTo(node, found.get(value)!);
                }
                continue;
            }
            path.pop();
            const before = path.at(-1);
            if (before) {
                leadsTo(before.node, earliest.get(node)!);
            }
            if (earliest.get(node) === found.get(node)) {
                const cycle = new Set(open.splice(open.lastIndexOf(node)));
                for (const member of cycle) {
                    isOpen.delete(member);
                    if (cycle.size > 1) {
                        cycles.set(member, cycle);
                    }
                }
            }
        }
    }
    return cycles;
}
