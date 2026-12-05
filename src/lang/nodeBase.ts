import type { SourceSpan } from './spans';

export interface Position {
    line: number;
    column: number;
}

export interface SourceLocation {
    start: Position;
    end: Position;
}

/** The outermost parentheses around a node, which the tree has no node for. */
export interface ParenExtra {
    parenStart?: number;
    /** Offset after the closing parenthesis. */
    parenEnd?: number;
}

export interface BaseNode extends SourceSpan {
    type: string;
    loc?: SourceLocation;
    range?: [number, number];
    extra?: ParenExtra;
    /** Set on a statement read from text that does not parse. */
    loose?: boolean;
}

/** A node of any type, its fields read by name. */
export interface OpenNode extends BaseNode {
    [field: string]: unknown;
}

/** `node`, to read or change its fields by name. */
export function openNode(node: BaseNode): OpenNode {
    return node as OpenNode;
}

export function isOpenNode(value: unknown): value is OpenNode {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as BaseNode).type === 'string' &&
        typeof (value as BaseNode).start === 'number' &&
        typeof (value as BaseNode).end === 'number'
    );
}
