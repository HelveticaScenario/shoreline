import type { Options, Position, TokenType } from 'acorn';
import type { FunctionExpression, Identifier, ShorelineNode } from './ast';
import type { BaseNode } from './nodeBase';

type ForInit = boolean | string;

/** The part of acorn's and acorn-typescript's parser the plugin builds on. */
export interface ParserInternals {
    readonly input: string;
    pos: number;
    start: number;
    end: number;
    startLoc: Position;
    lastTokStart: number;
    lastTokEnd: number;
    type: TokenType;
    value: unknown;
    labels: readonly unknown[];
    shouldParseArrowReturnType: unknown;
    shouldParseAsyncArrowReturnType: unknown;
    readonly acornTypeScript: {
        tokenIsIdentifier(type: TokenType): boolean;
    };
    /** Undoes its changes when the parser gives up what it is reading. */
    readonly parseEffects: { append<T>(list: T[], item: T): void };
    raise(pos: number, message: string): void;
    raiseRecoverable(pos: number, message: string): void;
    nextToken(): void;
    next(): void;
    eat(type: TokenType): boolean;
    expect(type: TokenType): void;
    semicolon(): void;
    unexpected(pos?: number): never;
    nextTokenStart(): number;
    startNode(): BaseNode;
    startNodeAt(pos: number, loc?: Position): BaseNode;
    finishNode<T extends ShorelineNode>(
        node: Omit<T, 'type'>,
        type: T['type'],
    ): T;
    declareName(name: string, bindingType: number, pos: number): void;
    checkLocalExport(id: ShorelineNode): void;
    adaptDirectivePrologue(statements: ShorelineNode[]): void;
    parseIdent(): Identifier;
    parseStatement(
        context: string | null,
        topLevel?: boolean,
        exports?: Record<string, boolean>,
    ): ShorelineNode;
    parseLabeledStatement(
        node: BaseNode,
        name: string,
        label: Identifier,
        context: string | null,
    ): ShorelineNode;
    parseVarStatement(
        node: BaseNode,
        kind: string,
        allowMissingInitializer?: boolean,
    ): ShorelineNode;
    parseExpression(forInit?: ForInit, errors?: unknown): ShorelineNode;
    parseMaybeAssign(
        forInit?: ForInit,
        errors?: unknown,
        afterLeft?: unknown,
    ): ShorelineNode;
    parseMaybeAssignOrigin(
        forInit?: ForInit,
        errors?: unknown,
        afterLeft?: unknown,
    ): ShorelineNode;
    parseConditional(
        test: ShorelineNode,
        startPos: number,
        startLoc: Position,
        forInit?: ForInit,
        errors?: unknown,
    ): ShorelineNode;
    parseSubscript(
        base: ShorelineNode,
        startPos: number,
        startLoc: Position,
        noCalls?: boolean,
        maybeAsyncArrow?: boolean,
        optionalChained?: boolean,
        forInit?: ForInit,
    ): ShorelineNode;
    parseParenItem(node: ShorelineNode): ShorelineNode;
    parseParenAndDistinguishExpression(
        canBeArrow: boolean,
        forInit?: ForInit,
    ): ShorelineNode;
    parseParenArrowList(
        startPos: number,
        startLoc: Position,
        params: ShorelineNode[],
        forInit?: ForInit,
    ): ShorelineNode;
    parseSubscriptAsyncArrow(
        startPos: number,
        startLoc: Position,
        params: ShorelineNode[],
        forInit?: ForInit,
    ): ShorelineNode;
    shouldParseArrow(params: ShorelineNode[]): boolean;
    shouldParseAsyncArrow(): boolean | undefined;
    parseExprList(
        close: TokenType,
        allowTrailingComma?: boolean,
        allowEmpty?: boolean,
        errors?: unknown,
    ): ShorelineNode[];
    parseObj(isPattern: boolean, errors?: unknown): ShorelineNode;
    parseClass(node: BaseNode, isStatement: boolean): ShorelineNode;
    parseMethod(
        isGenerator: boolean,
        isAsync: boolean,
        allowDirectSuper?: boolean,
        inClassScope?: boolean,
        method?: { kind: string },
    ): FunctionExpression;
    parseBindingList(
        close: TokenType,
        allowEmpty?: boolean,
        allowTrailingComma?: boolean,
    ): ShorelineNode[];
    parseFunctionParams(node: BaseNode): unknown;
    toAssignable(
        node: ShorelineNode,
        isBinding?: boolean,
        errors?: unknown,
        keepCast?: boolean,
    ): ShorelineNode;
    tsParseTypeAnnotation(): ShorelineNode;
    readonly tsParseConstModifier: (node: BaseNode) => void;
    tsTryParseTypeParameters(
        parseModifiers?: (node: BaseNode) => void,
    ): ShorelineNode | undefined;
    parseExprAtom(errors?: unknown, forInit?: ForInit): ShorelineNode;
    parseMaybeUnary(
        errors?: unknown,
        sawUnary?: boolean,
        incDec?: boolean,
        forInit?: ForInit,
    ): ShorelineNode;
    parseExprSubscripts(errors?: unknown, forInit?: ForInit): ShorelineNode;
    checkExpressionErrors(errors?: unknown, andThrow?: boolean): boolean;
    canInsertSemicolon(): boolean;
    checkLValSimple(
        expr: ShorelineNode,
        bindingType?: number,
        checkClashes?: Record<string, boolean>,
    ): void;
    buildBinary(
        startPos: number,
        startLoc: Position,
        left: ShorelineNode,
        right: ShorelineNode,
        op: unknown,
        logical: boolean,
    ): ShorelineNode;
    tsParseImportType(): ShorelineNode;
    tsParseEntityName(): ShorelineNode;
    tsParseTypeArguments(): ShorelineNode;
    tsMatchLeftRelational(): boolean;
    tsTryParseIndexSignature(node: BaseNode): ShorelineNode | undefined;
    tsParseModifier(
        allowed: readonly string[],
        stopOnStartOfClassStaticBlock?: boolean,
    ): string | undefined;
    tsParseModifiers(options: { modified: BaseNode }): unknown;
    tryParse(read: (abort: () => never) => ShorelineNode): ParseAttempt;
}

export interface AcornError extends SyntaxError {
    pos: number;
    /** Where the parser had read to. */
    raisedAt: number;
    /** Where the token that could not be read starts, if one could not. */
    tokenStart?: number;
}

export interface ParseAttempt {
    node: ShorelineNode | null;
    error: unknown;
}

export type ParserConstructor<T extends ParserInternals = ParserInternals> =
    new (options: Options, input: string, startPos?: number) => T;
