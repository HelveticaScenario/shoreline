import { Parser, tokTypes, type Position as AcornPos } from 'acorn';
import { tsPlugin } from '@sveltejs/acorn-typescript';
import type {
    Identifier,
    InlineBindingExpression,
    InvalidPatternQuote,
    ShorelineNode,
} from './ast';

type AcornParserClass = typeof Parser;

interface TsParserInternal {
    input: string;
    pos: number;
    start: number;
    end: number;
    startLoc: AcornPos;
    endLoc: AcornPos;
    type: (typeof tokTypes)[keyof typeof tokTypes];
    value: unknown;
    next(): void;
    eat(type: (typeof tokTypes)[keyof typeof tokTypes]): boolean;
    expect(type: (typeof tokTypes)[keyof typeof tokTypes]): void;
    startNode(): Record<string, unknown>;
    startNodeAt(pos: number, loc?: AcornPos): Record<string, unknown>;
    finishNode(node: Record<string, unknown>, type: string): ShorelineNode;
    parseMaybeAssign(
        forInit?: boolean | string,
        refDestructuringErrors?: unknown,
        afterLeftParse?: unknown,
    ): ShorelineNode;
    parseMaybeAssignOrigin(
        forInit?: boolean | string,
        refDestructuringErrors?: unknown,
        afterLeftParse?: unknown,
    ): ShorelineNode;
    parseConditional(
        expr: ShorelineNode,
        startPos: number,
        startLoc: AcornPos,
        forInit?: boolean | string,
        refDestructuringErrors?: unknown,
    ): ShorelineNode;
    parseStatement(
        context: string | null,
        topLevel?: boolean,
        exports?: Record<string, boolean>,
    ): ShorelineNode;
    parseSubscript(
        base: ShorelineNode,
        startPos: number,
        startLoc: AcornPos,
        noCalls?: boolean,
        maybeAsyncArrow?: boolean,
        optionalChained?: boolean,
        forInit?: boolean | string,
    ): ShorelineNode;
    parseParenItem(node: ShorelineNode): ShorelineNode;
    parseParenAndDistinguishExpression(
        canBeArrow: boolean,
        forInit?: boolean | string,
    ): ShorelineNode;
    parseExprList(
        close: (typeof tokTypes)[keyof typeof tokTypes],
        allowTrailingComma?: boolean,
        allowEmpty?: boolean,
        refDestructuringErrors?: unknown,
    ): ShorelineNode[];
    parseObj(
        isPattern: boolean,
        refDestructuringErrors?: unknown,
    ): ShorelineNode;
    tsParseTypeAnnotation(): ShorelineNode;
    tryParse<T>(fn: (abort: () => never) => T): {
        node: T | null;
        error: unknown;
        thrown: boolean;
        aborted: boolean;
    };
}

function isColonEqualsAhead(input: string, colonEnd: number): boolean {
    if (input.charCodeAt(colonEnd) !== 61 /* = */) {
        return false;
    }
    const next = input.charCodeAt(colonEnd + 1);
    return next !== 61 /* == */ && next !== 62; /* => */
}

function shorelinePlugin(BaseParser: AcornParserClass): AcornParserClass {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Base = BaseParser as any;

    class ShorelineAcornParser extends Base {
        _ternaryConsequentDepth = 0;
        _stmtStart = -1;

        parseStatement(
            context: string | null,
            topLevel?: boolean,
            exports?: Record<string, boolean>,
        ): ShorelineNode {
            const self = this as unknown as TsParserInternal & {
                _stmtStart: number;
            };
            const prevStmtStart = self._stmtStart;
            self._stmtStart = context === 'label' ? -1 : self.start;
            try {
                return super.parseStatement(context, topLevel, exports);
            } finally {
                self._stmtStart = prevStmtStart;
            }
        }

        parseConditional(
            expr: ShorelineNode,
            startPos: number,
            startLoc: AcornPos,
            forInit?: boolean | string,
            _refDestructuringErrors?: unknown,
        ): ShorelineNode {
            const self = this as unknown as TsParserInternal & {
                _ternaryConsequentDepth: number;
            };
            if (self.eat(tokTypes.question)) {
                const node = self.startNodeAt(startPos, startLoc);
                node.test = expr;
                self._ternaryConsequentDepth++;
                try {
                    node.consequent = self.parseMaybeAssign();
                } finally {
                    self._ternaryConsequentDepth--;
                }
                self.expect(tokTypes.colon);
                node.alternate = self.parseMaybeAssign(forInit);
                return self.finishNode(node, 'ConditionalExpression');
            }
            return expr;
        }

        parseParenItem(node: ShorelineNode): ShorelineNode {
            const self = this as unknown as TsParserInternal;
            if (
                self.type === tokTypes.colon &&
                isColonEqualsAhead(self.input, self.end)
            ) {
                return node;
            }
            return super.parseParenItem(node);
        }

        parseParenAndDistinguishExpression(
            canBeArrow: boolean,
            forInit?: boolean | string,
        ): ShorelineNode {
            const self = this as unknown as TsParserInternal & {
                _ternaryConsequentDepth: number;
            };
            const saved = self._ternaryConsequentDepth;
            self._ternaryConsequentDepth = 0;
            try {
                return super.parseParenAndDistinguishExpression(
                    canBeArrow,
                    forInit,
                );
            } finally {
                self._ternaryConsequentDepth = saved;
            }
        }

        parseExprList(
            close: (typeof tokTypes)[keyof typeof tokTypes],
            allowTrailingComma?: boolean,
            allowEmpty?: boolean,
            refDestructuringErrors?: unknown,
        ): ShorelineNode[] {
            const self = this as unknown as TsParserInternal & {
                _ternaryConsequentDepth: number;
            };
            const saved = self._ternaryConsequentDepth;
            self._ternaryConsequentDepth = 0;
            try {
                return super.parseExprList(
                    close,
                    allowTrailingComma,
                    allowEmpty,
                    refDestructuringErrors,
                );
            } finally {
                self._ternaryConsequentDepth = saved;
            }
        }

        parseObj(
            isPattern: boolean,
            refDestructuringErrors?: unknown,
        ): ShorelineNode {
            const self = this as unknown as TsParserInternal & {
                _ternaryConsequentDepth: number;
            };
            const saved = self._ternaryConsequentDepth;
            self._ternaryConsequentDepth = 0;
            try {
                return super.parseObj(isPattern, refDestructuringErrors);
            } finally {
                self._ternaryConsequentDepth = saved;
            }
        }

        parseSubscript(
            base: ShorelineNode,
            startPos: number,
            startLoc: AcornPos,
            noCalls?: boolean,
            maybeAsyncArrow?: boolean,
            optionalChained?: boolean,
            forInit?: boolean | string,
        ): ShorelineNode {
            const self = this as unknown as TsParserInternal;
            if (
                base.type === 'Identifier' &&
                (base as unknown as Identifier).name === '$' &&
                self.type === tokTypes.string &&
                self.start === base.end
            ) {
                const rawString = self.input.slice(self.start, self.end);
                const quote = rawString[0] as "'" | '"';
                const body = rawString.slice(1, -1);
                const node = self.startNodeAt(startPos, startLoc);
                node.quote = quote;
                node.rawString = rawString;
                node.body = body;
                self.next();
                return self.finishNode(
                    node,
                    'InvalidPatternQuote',
                ) as unknown as InvalidPatternQuote;
            }
            return super.parseSubscript(
                base,
                startPos,
                startLoc,
                noCalls,
                maybeAsyncArrow,
                optionalChained,
                forInit,
            );
        }

        parseMaybeAssignOrigin(
            forInit?: boolean | string,
            refDestructuringErrors?: unknown,
            afterLeftParse?: unknown,
        ): ShorelineNode {
            const self = this as unknown as TsParserInternal & {
                _ternaryConsequentDepth: number;
                _stmtStart: number;
            };
            const startPos = self.start;
            const startLoc = self.startLoc;

            const left = super.parseMaybeAssignOrigin(
                forInit,
                refDestructuringErrors,
                afterLeftParse,
            );

            if (self.type !== tokTypes.colon) {
                return left;
            }

            if (isColonEqualsAhead(self.input, self.end)) {
                const operatorStart = self.start;
                self.next();
                const operatorEnd = self.end;
                self.expect(tokTypes.eq);
                const right = self.parseMaybeAssign(forInit);
                const node = self.startNodeAt(startPos, startLoc);
                if (left.type === 'TSTypeCastExpression') {
                    node.id = left.expression;
                    node.typeAnnotation = left.typeAnnotation;
                } else {
                    node.id = left;
                    node.typeAnnotation = null;
                }
                node.operatorStart = operatorStart;
                node.operatorEnd = operatorEnd;
                node.right = right;
                return self.finishNode(
                    node,
                    'InlineBindingExpression',
                ) as unknown as InlineBindingExpression;
            }

            if (
                left.type === 'Identifier' &&
                left.start !== self._stmtStart &&
                self.input.indexOf(':=', self.end) !== -1
            ) {
                const attempt = self.tryParse((abort) => {
                    const typeAnnotation = self.tsParseTypeAnnotation();
                    if (
                        self.type !== tokTypes.colon ||
                        !isColonEqualsAhead(self.input, self.end)
                    ) {
                        abort();
                    }
                    const operatorStart = self.start;
                    self.next();
                    const operatorEnd = self.end;
                    self.expect(tokTypes.eq);
                    const right = self.parseMaybeAssign(forInit);
                    if (
                        self._ternaryConsequentDepth > 0 &&
                        self.type !== tokTypes.colon
                    ) {
                        abort();
                    }
                    const node = self.startNodeAt(startPos, startLoc);
                    node.id = left;
                    node.typeAnnotation = typeAnnotation;
                    node.operatorStart = operatorStart;
                    node.operatorEnd = operatorEnd;
                    node.right = right;
                    return self.finishNode(
                        node,
                        'InlineBindingExpression',
                    ) as unknown as InlineBindingExpression;
                });
                if (attempt.node) {
                    return attempt.node;
                }
            }

            return left;
        }
    }
    return ShorelineAcornParser as unknown as typeof Parser;
}

export const StrictShorelineParser = Parser.extend(tsPlugin(), shorelinePlugin);
