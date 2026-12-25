/** The JavaScript statements of a patch's tree, and their parts. */
import type { ShorelineNode } from './ast';
import type { Identifier } from './estreeNodes';
import type { BaseNode } from './nodeBase';

export interface ExpressionStatement extends BaseNode {
    type: 'ExpressionStatement';
    expression: ShorelineNode;
    directive?: string;
}

export interface BlockStatement extends BaseNode {
    type: 'BlockStatement';
    body: ShorelineNode[];
}

export interface VariableDeclaration extends BaseNode {
    type: 'VariableDeclaration';
    kind: string;
    declarations: VariableDeclarator[];
    declare?: boolean;
}

export interface VariableDeclarator extends BaseNode {
    type: 'VariableDeclarator';
    id: ShorelineNode;
    init: ShorelineNode | null;
    definite?: boolean;
}

export interface IfStatement extends BaseNode {
    type: 'IfStatement';
    test: ShorelineNode;
    consequent: ShorelineNode;
    alternate: ShorelineNode | null;
}

export interface SwitchStatement extends BaseNode {
    type: 'SwitchStatement';
    discriminant: ShorelineNode;
    cases: SwitchCase[];
}

export interface SwitchCase extends BaseNode {
    type: 'SwitchCase';
    test: ShorelineNode | null;
    consequent: ShorelineNode[];
}

export interface WhileStatement extends BaseNode {
    type: 'DoWhileStatement' | 'WhileStatement';
    test: ShorelineNode;
    body: ShorelineNode;
}

export interface ForStatement extends BaseNode {
    type: 'ForStatement';
    init: ShorelineNode | null;
    test: ShorelineNode | null;
    update: ShorelineNode | null;
    body: ShorelineNode;
}

export interface ForInStatement extends BaseNode {
    type: 'ForInStatement';
    left: ShorelineNode;
    right: ShorelineNode;
    body: ShorelineNode;
}

export interface ForOfStatement extends BaseNode {
    type: 'ForOfStatement';
    left: ShorelineNode;
    right: ShorelineNode;
    body: ShorelineNode;
    await: boolean;
}

export interface LabeledStatement extends BaseNode {
    type: 'LabeledStatement';
    label: Identifier;
    body: ShorelineNode;
}

export interface JumpStatement extends BaseNode {
    type: 'BreakStatement' | 'ContinueStatement';
    label: Identifier | null;
}

export interface ReturnStatement extends BaseNode {
    type: 'ReturnStatement';
    argument: ShorelineNode | null;
}

export interface ThrowStatement extends BaseNode {
    type: 'ThrowStatement';
    argument: ShorelineNode;
}

export interface TryStatement extends BaseNode {
    type: 'TryStatement';
    block: ShorelineNode;
    handler: CatchClause | null;
    finalizer: ShorelineNode | null;
}

export interface CatchClause extends BaseNode {
    type: 'CatchClause';
    param: ShorelineNode | null;
    body: ShorelineNode;
}

export interface WithStatement extends BaseNode {
    type: 'WithStatement';
    object: ShorelineNode;
    body: ShorelineNode;
}

export interface ImportDeclaration extends BaseNode {
    type: 'ImportDeclaration';
    source: ShorelineNode;
    specifiers: ShorelineNode[];
    importKind?: string;
}

export interface ImportSpecifier extends BaseNode {
    type: 'ImportSpecifier';
    local: ShorelineNode;
    imported: ShorelineNode;
}

export interface ImportBinding extends BaseNode {
    type: 'ImportDefaultSpecifier' | 'ImportNamespaceSpecifier';
    local: ShorelineNode;
}

export interface ImportAttribute extends BaseNode {
    type: 'ImportAttribute';
    key: ShorelineNode;
    value: ShorelineNode;
}

export interface ExportNamedDeclaration extends BaseNode {
    type: 'ExportNamedDeclaration';
    declaration: ShorelineNode | null;
    specifiers: ShorelineNode[];
    source: ShorelineNode | null;
    exportKind?: string;
}

export interface ExportSpecifier extends BaseNode {
    type: 'ExportSpecifier';
    local: ShorelineNode;
    exported: ShorelineNode;
}

export interface ExportDefaultDeclaration extends BaseNode {
    type: 'ExportDefaultDeclaration';
    declaration: ShorelineNode;
}

export interface ExportAllDeclaration extends BaseNode {
    type: 'ExportAllDeclaration';
    exported: ShorelineNode | null;
    source: ShorelineNode;
}

export type StatementNode =
    | BlockStatement
    | CatchClause
    | ExportAllDeclaration
    | ExportDefaultDeclaration
    | ExportNamedDeclaration
    | ExportSpecifier
    | ExpressionStatement
    | ForInStatement
    | ForOfStatement
    | ForStatement
    | IfStatement
    | ImportAttribute
    | ImportBinding
    | ImportDeclaration
    | ImportSpecifier
    | JumpStatement
    | LabeledStatement
    | ReturnStatement
    | SwitchCase
    | SwitchStatement
    | ThrowStatement
    | TryStatement
    | VariableDeclaration
    | VariableDeclarator
    | WhileStatement
    | WithStatement;
