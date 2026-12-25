import {
    isIdentifier,
    isNode,
    outerRange,
    type Identifier,
    type ShorelineNode,
    type SourceSpan,
} from './ast';
import { openNode, type OpenNode } from './nodeBase';
import { containsSpan, isSameSpan } from './spans';

/** A node around another, and the key it holds it, or what is around it, under. */
export interface AncestorStep {
    node: ShorelineNode;
    childKey: string;
}

const SKIP_KEYS = new Set(['loc', 'range', 'comments', 'tokens', 'parent']);

/** Where a walk is among the children of a node. */
class Frame implements AncestorStep {
    childKey = '';
    readonly fields: OpenNode;
    readonly keys: readonly string[];
    nextKey = 0;
    items: readonly unknown[] | null = null;
    nextItem = 0;

    constructor(readonly node: ShorelineNode) {
        this.fields = openNode(node);
        this.keys = Object.keys(node);
    }

    /** The next child, whose key is then `childKey`, or null after the last. */
    next(): ShorelineNode | null {
        while (true) {
            if (this.items) {
                while (this.nextItem < this.items.length) {
                    const item = this.items[this.nextItem++];
                    if (isNode(item)) {
                        return item;
                    }
                }
                this.items = null;
            }
            if (this.nextKey === this.keys.length) {
                return null;
            }
            const key = this.keys[this.nextKey++];
            if (SKIP_KEYS.has(key)) {
                continue;
            }
            const value = this.fields[key];
            if (typeof value !== 'object') {
                continue;
            }
            if (Array.isArray(value)) {
                this.childKey = key;
                this.items = value;
                this.nextItem = 0;
            } else if (isNode(value)) {
                this.childKey = key;
                return value;
            }
        }
    }
}

/** Visits every direct child AST node of `node`. */
export function forEachChildNode(
    node: ShorelineNode,
    visit: (child: ShorelineNode, key: string) => void,
): void {
    const frame = new Frame(node);
    for (let child = frame.next(); child; child = frame.next()) {
        visit(child, frame.childKey);
    }
}

/** What a walk does at a node; `false` keeps it out of the node's children. */
export type Enter = (
    node: ShorelineNode,
    parent: ShorelineNode | null,
    key: string | null,
    /** The nodes around `node`, outermost first. The walk reuses the list. */
    path: readonly Readonly<AncestorStep>[],
) => boolean | void;

/**
 * Visits `root` and what is in it, each node before its children. A patch can
 * nest deeper than the call stack, as a long chain of calls does, so the walk
 * keeps a stack of its own.
 */
export function walkAst(root: ShorelineNode, enter: Enter): void {
    const path: Frame[] = [];
    if (enter(root, null, null, path) === false) {
        return;
    }
    path.push(new Frame(root));
    while (path.length > 0) {
        const frame = path[path.length - 1];
        const child = frame.next();
        if (!child) {
            path.pop();
        } else if (enter(child, frame.node, frame.childKey, path) !== false) {
            path.push(new Frame(child));
        }
    }
}

/** A node and what is around it, from the root in. */
export class PlacedNode {
    constructor(
        readonly node: ShorelineNode,
        private readonly outer: PlacedNode | null,
        private readonly key: string | null,
    ) {}

    get path(): Readonly<AncestorStep>[] {
        const path: AncestorStep[] = [];
        for (let { key, outer }: PlacedNode = this; outer;) {
            path.push({ childKey: key!, node: outer.node });
            ({ key, outer } = outer);
        }
        return path.reverse();
    }
}

/**
 * The nodes that hold all of `span`, outermost first, each in the one before.
 * A cursor between two nodes is in the one that starts there; with `touching`,
 * both are found, and so is what is in each. With `parens`, a node holds the
 * parentheses around it.
 */
export function nodesAround(
    root: ShorelineNode,
    span: SourceSpan,
    { parens = false, touching = false } = {},
): PlacedNode[] {
    const found: PlacedNode[] = [];
    const around: PlacedNode[] = [];
    walkAst(root, (node, _parent, key, path) => {
        const range = parens ? outerRange(node) : node;
        if (!containsSpan(range, span)) {
            return false;
        }
        const other = touching ? undefined : found.at(path.length)?.node;
        if (other) {
            // The value of `{ name }` is at the place of its key.
            if (range.start !== span.start && !isSameSpan(node, other)) {
                return false;
            }
            found.length = path.length;
        }
        const placed = new PlacedNode(
            node,
            around[path.length - 1] ?? null,
            key,
        );
        around[path.length] = placed;
        found.push(placed);
    });
    return found;
}

/** The name that holds the character at `offset`. */
export function nameAt(root: ShorelineNode, offset: number): Identifier | null {
    const node = nodesAt(root, offset).at(-1);
    return isIdentifier(node) ? node : null;
}

/** The nodes that hold the character at `offset`, outermost first. */
export function nodesAt(root: ShorelineNode, offset: number): ShorelineNode[] {
    return nodesAround(root, { end: offset + 1, start: offset }).map(
        ({ node }) => node,
    );
}

/** The nodes that `offset` is in or beside, innermost first. */
export function nodesTouching(
    root: ShorelineNode,
    offset: number,
): ShorelineNode[] {
    const span = { end: offset, start: offset };
    return nodesAround(root, span, { touching: true })
        .slice(1)
        .map(({ node, path }) => ({ depth: path.length, node }))
        .sort((a, b) => b.depth - a.depth)
        .map(({ node }) => node);
}

/** The calls in `root`, each before those in it. */
export function callsIn(root: ShorelineNode): ShorelineNode[] {
    const calls: ShorelineNode[] = [];
    walkAst(root, (node) => {
        if (node.type === 'CallExpression') {
            calls.push(node);
        }
    });
    return calls;
}
