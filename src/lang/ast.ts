import { computeLineStarts } from 'typescript-7/ast/scanner';

export interface Position {
    line: number;
    column: number;
}

export interface SourceLocation {
    start: Position;
    end: Position;
}

export interface BaseNode {
    type: string;
    start: number;
    end: number;
    loc?: SourceLocation;
    range?: [number, number];
    [key: string]: unknown;
}

export interface Identifier extends BaseNode {
    type: 'Identifier';
    name: string;
    typeAnnotation?: BaseNode | null;
    optional?: boolean;
}

export interface Literal extends BaseNode {
    type: 'Literal';
    value: string | number | boolean | bigint | RegExp | null;
    raw?: string;
}

export interface TrackPrefix {
    muted: boolean;
    soloed: boolean;
    start: number;
    end: number;
}

export interface TrackSuffix {
    kind: 'group' | 'stereo' | 'mono';
    value: string;
    channel?: number;
    dollarStart: number;
    start: number;
    end: number;
}

export interface TrackStatement extends BaseNode {
    type: 'TrackStatement';
    label: {
        raw: string;
        start: number;
        end: number;
    };
    prefix: TrackPrefix;
    name: {
        value: string;
        displayName: string;
        start: number;
        end: number;
    };
    suffix: TrackSuffix | null;
    colonEnd: number;
    body: Expression;
}

export interface InlineBindingExpression extends BaseNode {
    type: 'InlineBindingExpression';
    id: Expression;
    typeAnnotation: BaseNode | null;
    operatorStart: number;
    operatorEnd: number;
    right: Expression;
}

export interface InvalidPatternQuote extends BaseNode {
    type: 'InvalidPatternQuote';
    quote: "'" | '"';
    rawString: string;
    body: string;
}

export interface Program extends BaseNode {
    type: 'Program';
    body: Statement[];
    sourceType: 'module' | 'script';
    comments?: Comment[];
}

export interface Comment {
    type: 'Line' | 'Block';
    value: string;
    start: number;
    end: number;
    loc?: SourceLocation;
    range?: [number, number];
}

export type Statement = BaseNode & Record<string, unknown>;
export type Expression = BaseNode & Record<string, unknown>;
export type ShorelineNode = BaseNode & Record<string, unknown>;

export interface ShorelineDiagnostic {
    code: string;
    start: number;
    end: number;
    message: string;
    severity: 'error' | 'warning';
    kind: 'syntax' | 'pattern-quote' | 'track' | 'binding';
}

export interface ParseResult {
    source: string;
    program: Program;
    comments: Comment[];
    diagnostics: ShorelineDiagnostic[];
    recovered: boolean;
}

export function isNode(value: unknown): value is ShorelineNode {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as BaseNode).type === 'string' &&
        typeof (value as BaseNode).start === 'number' &&
        typeof (value as BaseNode).end === 'number'
    );
}

export function isTrackStatement(node: unknown): node is TrackStatement {
    return isNode(node) && node.type === 'TrackStatement';
}

export function isInlineBindingExpression(
    node: unknown,
): node is InlineBindingExpression {
    return isNode(node) && node.type === 'InlineBindingExpression';
}

export function isInvalidPatternQuote(
    node: unknown,
): node is InvalidPatternQuote {
    return isNode(node) && node.type === 'InvalidPatternQuote';
}

export function isIdentifier(node: unknown): node is Identifier {
    return isNode(node) && node.type === 'Identifier';
}

const SKIP_KEYS = new Set(['loc', 'range', 'comments', 'tokens', 'parent']);

/** Visits every direct child AST node of `node`. */
export function forEachChildNode(
    node: ShorelineNode,
    visit: (child: ShorelineNode, key: string) => void,
): void {
    for (const key of Object.keys(node)) {
        if (SKIP_KEYS.has(key)) {
            continue;
        }
        const value = node[key];
        if (Array.isArray(value)) {
            for (const item of value) {
                if (isNode(item)) {
                    visit(item, key);
                }
            }
        } else if (isNode(value)) {
            visit(value, key);
        }
    }
}

/** Walks `node` and all descendants depth-first. Return `false` to skip a subtree. */
export function walkAst(
    node: ShorelineNode,
    enter: (
        current: ShorelineNode,
        parent: ShorelineNode | null,
        key: string | null,
    ) => boolean | void,
    parent: ShorelineNode | null = null,
    key: string | null = null,
): void {
    if (enter(node, parent, key) === false) {
        return;
    }
    forEachChildNode(node, (child, childKey) => {
        walkAst(child, enter, node, childKey);
    });
}

/** Finds the innermost AST node covering `offset` (inclusive of start, exclusive of end unless empty). */
export function findInnermostNodeAt(
    root: ShorelineNode,
    offset: number,
): { node: ShorelineNode; ancestors: ShorelineNode[] } | null {
    if (offset < root.start || offset > root.end) {
        return null;
    }
    const ancestors: ShorelineNode[] = [];
    let current: ShorelineNode = root;
    for (;;) {
        let next: ShorelineNode | null = null;
        forEachChildNode(current, (child) => {
            if (
                next === null &&
                child.start <= offset &&
                (offset < child.end ||
                    (offset === child.end && child.start === child.end))
            ) {
                next = child;
            }
        });
        if (!next) {
            return { ancestors, node: current };
        }
        ancestors.push(current);
        current = next;
    }
}

/** UTF-16 line-start index built with TypeScript 7's scanner. */
export class LineIndex {
    readonly starts: readonly number[];

    constructor(readonly text: string) {
        this.starts = computeLineStarts(text);
    }

    /** 0-based `{ line, character }` for UTF-16 `offset`. */
    positionAt(offset: number): { line: number; character: number } {
        const clamped = Math.max(0, Math.min(offset, this.text.length));
        let lo = 0;
        let hi = this.starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.starts[mid] <= clamped) {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        return {
            character: clamped - this.starts[lo],
            line: lo,
        };
    }

    /** UTF-16 offset for 0-based `{ line, character }`. */
    offsetAt(line: number, character: number): number {
        if (line <= 0) {
            return Math.max(0, Math.min(character, this.text.length));
        }
        if (line >= this.starts.length) {
            return this.text.length;
        }
        const lineStart = this.starts[line];
        const nextLineStart =
            line + 1 < this.starts.length
                ? this.starts[line + 1]
                : this.text.length;
        return Math.max(
            lineStart,
            Math.min(lineStart + Math.max(0, character), nextLineStart),
        );
    }
}
