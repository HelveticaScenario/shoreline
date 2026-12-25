/** The nodes of a patch's tree that only TypeScript has. */
import type { ShorelineNode } from './ast';
import type { Identifier } from './estreeNodes';
import type { BaseNode } from './nodeBase';

/** Types with no parts. */
export interface TSKeywordType extends BaseNode {
    type:
        | 'TSAnyKeyword'
        | 'TSBigIntKeyword'
        | 'TSBooleanKeyword'
        | 'TSIntrinsicKeyword'
        | 'TSNeverKeyword'
        | 'TSNullKeyword'
        | 'TSNumberKeyword'
        | 'TSObjectKeyword'
        | 'TSStringKeyword'
        | 'TSSymbolKeyword'
        | 'TSThisType'
        | 'TSUndefinedKeyword'
        | 'TSUnknownKeyword'
        | 'TSVoidKeyword';
}

/** An expression with a type written on it. */
export interface TSTypedExpression extends BaseNode {
    type:
        | 'TSAsExpression'
        | 'TSSatisfiesExpression'
        | 'TSTypeAssertion'
        | 'TSTypeCastExpression';
    expression: ShorelineNode;
    typeAnnotation: ShorelineNode;
}

export interface TSNonNullExpression extends BaseNode {
    type: 'TSNonNullExpression';
    expression: ShorelineNode;
}

export interface TSInstantiationExpression extends BaseNode {
    type: 'TSInstantiationExpression';
    expression: ShorelineNode;
    typeArguments: ShorelineNode;
}

export interface TSTypeAnnotation extends BaseNode {
    type: 'TSTypeAnnotation';
    typeAnnotation: ShorelineNode;
}

/** A type written around one other type. */
export interface TSWrappedType extends BaseNode {
    type: 'TSOptionalType' | 'TSParenthesizedType' | 'TSRestType';
    typeAnnotation: ShorelineNode;
}

export interface TSTypeOperator extends BaseNode {
    type: 'TSTypeOperator';
    operator: string;
    typeAnnotation: ShorelineNode;
}

export interface TSTypeReference extends BaseNode {
    type: 'TSTypeReference';
    typeName: ShorelineNode;
    typeArguments?: ShorelineNode | null;
}

export interface TSTypeQuery extends BaseNode {
    type: 'TSTypeQuery';
    exprName: ShorelineNode;
    typeArguments?: ShorelineNode | null;
}

export interface TSQualifiedName extends BaseNode {
    type: 'TSQualifiedName';
    left: ShorelineNode;
    right: Identifier;
}

export interface TSTypeList extends BaseNode {
    type: 'TSIntersectionType' | 'TSUnionType';
    types: ShorelineNode[];
}

export interface TSLiteralType extends BaseNode {
    type: 'TSLiteralType';
    literal: ShorelineNode;
}

export interface TSArrayType extends BaseNode {
    type: 'TSArrayType';
    elementType: ShorelineNode;
}

export interface TSTupleType extends BaseNode {
    type: 'TSTupleType';
    elementTypes: ShorelineNode[];
}

export interface TSNamedTupleMember extends BaseNode {
    type: 'TSNamedTupleMember';
    label: Identifier;
    elementType: ShorelineNode;
    optional?: boolean;
}

export interface TSIndexedAccessType extends BaseNode {
    type: 'TSIndexedAccessType';
    objectType: ShorelineNode;
    indexType: ShorelineNode;
}

export interface TSConditionalType extends BaseNode {
    type: 'TSConditionalType';
    checkType: ShorelineNode;
    extendsType: ShorelineNode;
    trueType: ShorelineNode;
    falseType: ShorelineNode;
}

export interface TSInferType extends BaseNode {
    type: 'TSInferType';
    typeParameter: TSTypeParameter;
}

export interface TSImportType extends BaseNode {
    type: 'TSImportType';
    argument: ShorelineNode;
    options: ShorelineNode | null;
    qualifier?: ShorelineNode;
    typeArguments?: ShorelineNode | null;
}

export interface TSMappedType extends BaseNode {
    type: 'TSMappedType';
    typeParameter: TSTypeParameter;
    nameType: ShorelineNode | null;
    typeAnnotation?: ShorelineNode | null;
    optional?: boolean | '+' | '-';
    readonly?: boolean | '+' | '-';
}

export interface TSTypeLiteral extends BaseNode {
    type: 'TSTypeLiteral';
    members: ShorelineNode[];
}

export interface TSTypePredicate extends BaseNode {
    type: 'TSTypePredicate';
    parameterName: ShorelineNode;
    typeAnnotation: ShorelineNode | null;
    asserts: boolean;
}

export interface TSTypeParameter extends BaseNode {
    type: 'TSTypeParameter';
    name: string;
    constraint?: ShorelineNode | null;
    default?: ShorelineNode | null;
}

export interface TSTypeParameterDeclaration extends BaseNode {
    type: 'TSTypeParameterDeclaration';
    params: TSTypeParameter[];
}

export interface TSTypeParameterInstantiation extends BaseNode {
    type: 'TSTypeParameterInstantiation';
    params: ShorelineNode[];
}

/** A type that takes parameters and gives a result. */
export interface TSSignature extends BaseNode {
    type:
        | 'TSCallSignatureDeclaration'
        | 'TSConstructSignatureDeclaration'
        | 'TSConstructorType'
        | 'TSFunctionType';
    parameters: ShorelineNode[];
    typeAnnotation?: ShorelineNode | null;
    typeParameters?: TSTypeParameterDeclaration | null;
}

export interface TSMethodSignature extends BaseNode {
    type: 'TSMethodSignature';
    key: ShorelineNode;
    computed: boolean;
    kind: 'get' | 'method' | 'set';
    optional?: boolean;
    parameters: ShorelineNode[];
    typeAnnotation?: ShorelineNode | null;
    typeParameters?: TSTypeParameterDeclaration | null;
}

export interface TSPropertySignature extends BaseNode {
    type: 'TSPropertySignature';
    key: ShorelineNode;
    computed: boolean;
    optional?: boolean;
    typeAnnotation?: ShorelineNode | null;
}

export interface TSIndexSignature extends BaseNode {
    type: 'TSIndexSignature';
    parameters: ShorelineNode[];
    typeAnnotation?: ShorelineNode | null;
    static?: boolean;
}

export interface TSInterfaceDeclaration extends BaseNode {
    type: 'TSInterfaceDeclaration';
    id: Identifier;
    body: TSInterfaceBody;
    extends?: ShorelineNode[];
    typeParameters?: TSTypeParameterDeclaration | null;
    declare?: boolean;
}

export interface TSInterfaceBody extends BaseNode {
    type: 'TSInterfaceBody';
    body: ShorelineNode[];
}

/** A name after `extends` or `implements`. */
export interface TSExpressionWithTypeArguments extends BaseNode {
    type: 'TSExpressionWithTypeArguments';
    expression: ShorelineNode;
    typeParameters?: ShorelineNode | null;
}

export interface TSTypeAliasDeclaration extends BaseNode {
    type: 'TSTypeAliasDeclaration';
    id: Identifier;
    typeAnnotation: ShorelineNode;
    typeParameters?: TSTypeParameterDeclaration | null;
    declare?: boolean;
}

export interface TSEnumDeclaration extends BaseNode {
    type: 'TSEnumDeclaration';
    id: Identifier;
    members: TSEnumMember[];
    const?: boolean;
    declare?: boolean;
}

export interface TSEnumMember extends BaseNode {
    type: 'TSEnumMember';
    id: ShorelineNode;
    initializer?: ShorelineNode;
}

export interface TSModuleDeclaration extends BaseNode {
    type: 'TSModuleDeclaration';
    id: ShorelineNode;
    body?: ShorelineNode;
    declare?: boolean;
    global?: boolean;
}

export interface TSModuleBlock extends BaseNode {
    type: 'TSModuleBlock';
    body: ShorelineNode[];
}

export interface TSImportEqualsDeclaration extends BaseNode {
    type: 'TSImportEqualsDeclaration';
    id: Identifier;
    moduleReference: ShorelineNode;
    importKind?: string;
    isExport?: boolean;
}

export interface TSExternalModuleReference extends BaseNode {
    type: 'TSExternalModuleReference';
    expression: ShorelineNode;
}

export interface TSExportAssignment extends BaseNode {
    type: 'TSExportAssignment';
    expression: ShorelineNode;
}

export interface TSNamespaceExportDeclaration extends BaseNode {
    type: 'TSNamespaceExportDeclaration';
    id: Identifier;
}

/** A constructor's parameter that is a property too. */
export interface TSParameterProperty extends BaseNode {
    type: 'TSParameterProperty';
    parameter: ShorelineNode;
    accessibility?: string;
    decorators?: ShorelineNode[];
    override?: boolean;
    readonly?: boolean;
}

export type TypescriptNode =
    | TSArrayType
    | TSConditionalType
    | TSEnumDeclaration
    | TSEnumMember
    | TSExportAssignment
    | TSExpressionWithTypeArguments
    | TSExternalModuleReference
    | TSImportEqualsDeclaration
    | TSImportType
    | TSIndexedAccessType
    | TSIndexSignature
    | TSInferType
    | TSInstantiationExpression
    | TSInterfaceBody
    | TSInterfaceDeclaration
    | TSKeywordType
    | TSLiteralType
    | TSMappedType
    | TSMethodSignature
    | TSModuleBlock
    | TSModuleDeclaration
    | TSNamedTupleMember
    | TSNamespaceExportDeclaration
    | TSNonNullExpression
    | TSParameterProperty
    | TSPropertySignature
    | TSQualifiedName
    | TSSignature
    | TSTupleType
    | TSTypeAliasDeclaration
    | TSTypeAnnotation
    | TSTypedExpression
    | TSTypeList
    | TSTypeLiteral
    | TSTypeOperator
    | TSTypeParameter
    | TSTypeParameterDeclaration
    | TSTypeParameterInstantiation
    | TSTypePredicate
    | TSTypeQuery
    | TSTypeReference
    | TSWrappedType;
