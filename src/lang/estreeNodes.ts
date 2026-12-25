/** The JavaScript nodes of a patch's tree, with the types written on them. */
import type { ShorelineNode } from './ast';
import type { BaseNode } from './nodeBase';
import type { StatementNode } from './statementNodes';

/** Nodes with no parts. */
export interface PlainNode extends BaseNode {
    type: 'DebuggerStatement' | 'EmptyStatement' | 'Super' | 'ThisExpression';
}

export interface Identifier extends BaseNode {
    type: 'Identifier';
    name: string;
    typeAnnotation?: ShorelineNode | null;
    optional?: boolean;
    decorators?: ShorelineNode[];
}

export interface PrivateIdentifier extends BaseNode {
    type: 'PrivateIdentifier';
    name: string;
}

export interface Literal extends BaseNode {
    type: 'Literal';
    value: string | number | boolean | bigint | RegExp | null;
    raw?: string;
    bigint?: string;
    regex?: { pattern: string; flags: string };
}

export interface TemplateElement extends BaseNode {
    type: 'TemplateElement';
    tail: boolean;
    value: { cooked: string | null; raw: string };
}

export interface TemplateLiteral extends BaseNode {
    type: 'TemplateLiteral';
    quasis: TemplateElement[];
    expressions: ShorelineNode[];
}

export interface TaggedTemplateExpression extends BaseNode {
    type: 'TaggedTemplateExpression';
    tag: ShorelineNode;
    quasi: TemplateLiteral;
    typeArguments?: ShorelineNode | null;
}

export interface ArrayExpression extends BaseNode {
    type: 'ArrayExpression';
    elements: (ShorelineNode | null)[];
}

export interface ObjectExpression extends BaseNode {
    type: 'ObjectExpression';
    properties: ShorelineNode[];
}

export interface Property extends BaseNode {
    type: 'Property';
    key: ShorelineNode;
    value: ShorelineNode;
    kind: 'init' | 'get' | 'set';
    method: boolean;
    shorthand: boolean;
    computed: boolean;
}

export interface ArrayPattern extends BaseNode {
    type: 'ArrayPattern';
    elements: (ShorelineNode | null)[];
    typeAnnotation?: ShorelineNode | null;
    optional?: boolean;
    decorators?: ShorelineNode[];
}

export interface ObjectPattern extends BaseNode {
    type: 'ObjectPattern';
    properties: ShorelineNode[];
    typeAnnotation?: ShorelineNode | null;
    optional?: boolean;
    decorators?: ShorelineNode[];
}

export interface AssignmentPattern extends BaseNode {
    type: 'AssignmentPattern';
    left: ShorelineNode;
    right: ShorelineNode;
    decorators?: ShorelineNode[];
}

export interface RestElement extends BaseNode {
    type: 'RestElement';
    argument: ShorelineNode;
    typeAnnotation?: ShorelineNode | null;
    decorators?: ShorelineNode[];
}

export interface SpreadElement extends BaseNode {
    type: 'SpreadElement';
    argument: ShorelineNode;
}

interface FunctionBase extends BaseNode {
    params: ShorelineNode[];
    async: boolean;
    generator: boolean;
    expression: boolean;
    returnType?: ShorelineNode | null;
    typeParameters?: ShorelineNode | null;
}

export interface FunctionDeclaration extends FunctionBase {
    type: 'FunctionDeclaration';
    id: Identifier | null;
    body: ShorelineNode;
    declare?: boolean;
}

export interface FunctionExpression extends FunctionBase {
    type: 'FunctionExpression';
    id?: Identifier | null;
    /** Left out of an overload's or an abstract method's value. */
    body?: ShorelineNode | null;
}

export interface ArrowFunctionExpression extends FunctionBase {
    type: 'ArrowFunctionExpression';
    body: ShorelineNode;
}

export type FunctionNode =
    ArrowFunctionExpression | FunctionDeclaration | FunctionExpression;

/** A function's signature with no body: an overload, or a `declare`d one. */
export interface TSDeclareFunction extends FunctionBase {
    type: 'TSDeclareFunction' | 'TSDeclareMethod';
    id?: Identifier | null;
    declare?: boolean;
}

interface ClassBase extends BaseNode {
    superClass: ShorelineNode | null;
    body: ClassBody;
    implements?: ShorelineNode[];
    typeParameters?: ShorelineNode | null;
    superTypeParameters?: ShorelineNode | null;
    decorators?: ShorelineNode[];
    abstract?: boolean;
    declare?: boolean;
}

export interface ClassDeclaration extends ClassBase {
    type: 'ClassDeclaration';
    id: Identifier | null;
}

export interface ClassExpression extends ClassBase {
    type: 'ClassExpression';
    id?: Identifier | null;
}

export type ClassNode = ClassDeclaration | ClassExpression;

export interface ClassBody extends BaseNode {
    type: 'ClassBody';
    body: ShorelineNode[];
}

interface ClassMember extends BaseNode {
    key: ShorelineNode;
    computed: boolean;
    static: boolean;
    abstract?: boolean;
    accessibility?: string;
    accessor?: boolean;
    declare?: boolean;
    decorators?: ShorelineNode[];
    optional?: boolean;
    override?: boolean;
    readonly?: boolean;
    typeParameters?: ShorelineNode | null;
}

export interface MethodDefinition extends ClassMember {
    type: 'MethodDefinition';
    kind: 'constructor' | 'method' | 'get' | 'set';
    value: FunctionExpression;
}

export interface PropertyDefinition extends ClassMember {
    type: 'PropertyDefinition';
    value: ShorelineNode | null;
    definite?: boolean;
    typeAnnotation?: ShorelineNode | null;
}

export interface StaticBlock extends BaseNode {
    type: 'StaticBlock';
    body: ShorelineNode[];
}

export interface Decorator extends BaseNode {
    type: 'Decorator';
    expression: ShorelineNode;
}

export interface UnaryExpression extends BaseNode {
    type: 'UnaryExpression';
    operator: string;
    prefix: boolean;
    argument: ShorelineNode;
}

export interface UpdateExpression extends BaseNode {
    type: 'UpdateExpression';
    operator: '++' | '--';
    prefix: boolean;
    argument: ShorelineNode;
}

export interface BinaryExpression extends BaseNode {
    type: 'BinaryExpression';
    operator: string;
    left: ShorelineNode;
    right: ShorelineNode;
}

export interface LogicalExpression extends BaseNode {
    type: 'LogicalExpression';
    operator: '&&' | '||' | '??';
    left: ShorelineNode;
    right: ShorelineNode;
}

export interface AssignmentExpression extends BaseNode {
    type: 'AssignmentExpression';
    operator: string;
    left: ShorelineNode;
    right: ShorelineNode;
}

export interface ConditionalExpression extends BaseNode {
    type: 'ConditionalExpression';
    test: ShorelineNode;
    consequent: ShorelineNode;
    alternate: ShorelineNode;
}

export interface CallExpression extends BaseNode {
    type: 'CallExpression';
    callee: ShorelineNode;
    arguments: ShorelineNode[];
    optional?: boolean;
    typeArguments?: ShorelineNode | null;
}

export interface NewExpression extends BaseNode {
    type: 'NewExpression';
    callee: ShorelineNode;
    arguments: ShorelineNode[];
    typeArguments?: ShorelineNode | null;
}

export interface MemberExpression extends BaseNode {
    type: 'MemberExpression';
    object: ShorelineNode;
    property: ShorelineNode;
    computed: boolean;
    optional?: boolean;
}

export interface ChainExpression extends BaseNode {
    type: 'ChainExpression';
    expression: ShorelineNode;
}

export interface ParenthesizedExpression extends BaseNode {
    type: 'ParenthesizedExpression';
    expression: ShorelineNode;
}

export interface SequenceExpression extends BaseNode {
    type: 'SequenceExpression';
    expressions: ShorelineNode[];
}

export interface YieldExpression extends BaseNode {
    type: 'YieldExpression';
    argument: ShorelineNode | null;
    delegate: boolean;
}

export interface AwaitExpression extends BaseNode {
    type: 'AwaitExpression';
    argument: ShorelineNode;
}

export interface MetaProperty extends BaseNode {
    type: 'MetaProperty';
    meta: Identifier;
    property: Identifier;
}

export interface ImportExpression extends BaseNode {
    type: 'ImportExpression';
    source: ShorelineNode;
    arguments?: ShorelineNode[];
}

export type EstreeNode =
    | ArrayExpression
    | ArrayPattern
    | AssignmentExpression
    | AssignmentPattern
    | AwaitExpression
    | BinaryExpression
    | CallExpression
    | ChainExpression
    | ClassBody
    | ClassNode
    | ConditionalExpression
    | Decorator
    | FunctionNode
    | Identifier
    | ImportExpression
    | Literal
    | LogicalExpression
    | MemberExpression
    | MetaProperty
    | MethodDefinition
    | NewExpression
    | ObjectExpression
    | ObjectPattern
    | ParenthesizedExpression
    | PlainNode
    | PrivateIdentifier
    | Property
    | PropertyDefinition
    | RestElement
    | SequenceExpression
    | SpreadElement
    | StatementNode
    | StaticBlock
    | TaggedTemplateExpression
    | TemplateElement
    | TemplateLiteral
    | TSDeclareFunction
    | UnaryExpression
    | UpdateExpression
    | YieldExpression;
