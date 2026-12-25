import type { OpenNode } from './nodeBase';

/** Where Prettier takes a node to start: at its decorators, if it has any. */
export function nodeStart(node: OpenNode): number {
    const declaration = node.declaration as OpenNode | undefined;
    const [first] = (declaration?.decorators ??
        node.decorators ??
        []) as OpenNode[];
    return first ? Math.min(nodeStart(first), node.start) : node.start;
}

/**
 * Where Prettier takes a node to end: before its semicolon, so a comment
 * between the two follows the node.
 */
export function nodeEnd(node: OpenNode): number {
    switch (node.type) {
        case 'BreakStatement':
            return jumpEnd(node, 'break');
        case 'ContinueStatement':
            return jumpEnd(node, 'continue');
        case 'DebuggerStatement':
            return node.start + 'debugger'.length;
        case 'ForInStatement':
        case 'ForOfStatement':
        case 'ForStatement':
        case 'LabeledStatement':
        case 'WhileStatement':
        case 'WithStatement':
            return nodeEnd(node.body as OpenNode);
        case 'IfStatement':
            return nodeEnd((node.alternate ?? node.consequent) as OpenNode);
        case 'VariableDeclaration':
            return nodeEnd((node.declarations as OpenNode[]).at(-1)!);
        default:
            return (node.__contentEnd as number | undefined) ?? node.end;
    }
}

function jumpEnd(node: OpenNode, keyword: string): number {
    const label = node.label as OpenNode | null;
    return label ? label.end : node.start + keyword.length;
}
