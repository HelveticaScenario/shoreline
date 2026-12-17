import type { PatchDialect } from './dialect';
import type { EstreeNode, Identifier } from './estreeNodes';
import { isOpenNode, type BaseNode, type SourceLocation } from './nodeBase';
import type { SourceSpan } from './spans';
import type { TrackLabel } from './trackLabels';
import type { TypescriptNode } from './typescriptNodes';

export type * from './estreeNodes';
export type * from './nodeBase';
export type * from './statementNodes';
export type * from './typescriptNodes';
export type { SourceSpan };

export interface TrackStatement extends BaseNode {
    type: 'TrackStatement';
    label: SourceSpan & { raw: string; parsed: TrackLabel };
    prefix: SourceSpan;
    name: SourceSpan & { value: string };
    /** The channel or group after the label's `$`. */
    suffix: SourceSpan | null;
    colonEnd: number;
    body: Expression;
}

export interface BlockExpression extends BaseNode {
    type: 'BlockExpression';
    body: Statement[];
}

export interface InlineBindingExpression extends BaseNode {
    type: 'InlineBindingExpression';
    id: Expression;
    typeAnnotation: ShorelineNode | null;
    operatorStart: number;
    operatorEnd: number;
    right: Expression;
}

export interface InvalidPatternQuote extends BaseNode {
    type: 'InvalidPatternQuote';
    /** The string with its quotes. */
    rawString: string;
}

export interface Program extends BaseNode {
    type: 'Program';
    body: Statement[];
    sourceType: 'module' | 'script';
    comments?: Comment[];
    dialect?: PatchDialect;
}

export interface Comment {
    type: 'Line' | 'Block';
    value: string;
    start: number;
    end: number;
    loc?: SourceLocation;
    range?: [number, number];
}

/** Every node a patch's tree can hold, told apart by `type`. */
export type ShorelineNode =
    | BlockExpression
    | EstreeNode
    | InlineBindingExpression
    | InvalidPatternQuote
    | Program
    | TrackStatement
    | TypescriptNode;

export type Statement = ShorelineNode;
export type Expression = ShorelineNode;

export interface ShorelineDiagnostic {
    /** One of `DIAGNOSTIC_CODES`. */
    code: string;
    start: number;
    end: number;
    message: string;
}

export function isNode(value: unknown): value is ShorelineNode {
    return isOpenNode(value);
}

export function isTrackStatement(node: unknown): node is TrackStatement {
    return isNode(node) && node.type === 'TrackStatement';
}

export function isBlockExpression(node: unknown): node is BlockExpression {
    return isNode(node) && node.type === 'BlockExpression';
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

/** The text to edit for `node`: its span with any parentheses around it. */
export function outerRange(node: BaseNode): SourceSpan {
    return {
        end: node.extra?.parenEnd ?? node.end,
        start: node.extra?.parenStart ?? node.start,
    };
}
