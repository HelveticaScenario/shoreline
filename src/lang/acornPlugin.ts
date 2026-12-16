import { Parser, tokTypes } from 'acorn';
import { tsPlugin } from '@sveltejs/acorn-typescript';
import { isIdentifierStart } from 'typescript-7/ast/scanner';
import {
    isIdentifier,
    isInlineBindingExpression,
    isValueBindingReference,
    type BlockExpression,
    type Identifier,
    type InlineBindingExpression,
    type InvalidPatternQuote,
    type ShorelineNode,
    type ValueBindingReference,
    type ValueBindingStatement,
} from './ast';
import { colonPlugin, isBindingColon, type ColonParser } from './colonPlugin';
import type { PatchDialect } from './dialect';
import { lenientPlugin } from './lenientPlugin';
import { openNode, type BaseNode } from './nodeBase';
import { NAME_PART } from './nodeQueries';
import type {
    AcornError,
    ParserConstructor,
    ParserInternals,
} from './parserInternals';
import { labelTargetMessage, valueBindingNameError } from './trackLabels';
import { typescriptPlugin } from './typescriptPlugin';

const IDENT_PART_RE = new RegExp(`^${NAME_PART}+`, 'u');

function createShorelinePlugin(
    dialect: PatchDialect,
): (BaseParser: typeof Parser) => typeof Parser {
    const sl2 = dialect === 'sl2';

    return function shorelinePlugin(BaseParser: typeof Parser): typeof Parser {
        const Base = BaseParser as unknown as ParserConstructor<ColonParser>;

        class ShorelineAcornParser extends Base {
            statementStart = -1;

            nextToken(): void {
                try {
                    super.nextToken();
                } catch (error) {
                    if (error instanceof SyntaxError) {
                        const thrown = error as AcornError;
                        // A comment left open is found before its token starts.
                        thrown.tokenStart ??=
                            this.start < this.end ? thrown.pos : this.start;
                    }
                    throw error;
                }
            }

            // Statements and labels

            parseStatement(
                context: string | null,
                topLevel?: boolean,
                exports?: Record<string, boolean>,
            ): ShorelineNode {
                const previous = this.statementStart;
                // A name that starts a statement is a label up to its `:`, so
                // `name: Type := value` cannot start one.
                this.statementStart = context === 'label' ? -1 : this.start;
                try {
                    return this.apart(() => {
                        if (sl2 && this.atValueBindingLabel()) {
                            return this.parseValueBindingStatement();
                        }
                        return this.atKeywordLabel()
                            ? this.parseKeywordLabel(context)
                            : // What a label may stand before is for the validator.
                              super.parseStatement(
                                  context === 'label' ? null : context,
                                  topLevel,
                                  exports,
                              );
                    });
                } finally {
                    this.statementStart = previous;
                }
            }

            parseLabeledStatement(
                node: BaseNode,
                name: string,
                label: Identifier,
                context: string | null,
            ): ShorelineNode {
                // A track still to be written, above the next one.
                if (
                    !context &&
                    this.startLoc.column === 0 &&
                    ((sl2 && this.atValueBindingLabel()) ||
                        (this.atName() && this.labelColonFollows()))
                ) {
                    this.raise(label.start, labelTargetMessage(name));
                }
                // In `.sl2`, `{ ... }` immediately after a top-level track label
                // is an expression (anonymous block or object literal), not a
                // BlockStatement, so `bass: { const s = $saw('c2'); s }` and
                // `bass: { ... }.track({ gain: 4 })` parse as track expressions.
                if (sl2 && !context && this.type === tokTypes.braceL) {
                    const exprStmt = this.startNode();
                    const expression = this.apart(() => this.parseExpression());
                    this.semicolon();
                    const body = this.finishNode(
                        Object.assign(exprStmt, { expression }),
                        'ExpressionStatement',
                    );
                    return this.finishNode(
                        Object.assign(node, { body, label }),
                        'LabeledStatement',
                    );
                }
                // An attempt is undone by array, and cannot undo labels that end
                // inside it.
                const { labels } = this;
                this.labels = [...labels];
                const labeled = super.parseLabeledStatement(
                    node,
                    name,
                    label,
                    context,
                );
                this.labels = labels;
                return labeled;
            }

            /** Whether a `~name:` value binding starts at the current token. */
            private atValueBindingLabel(): boolean {
                if (this.type !== tokTypes.prefix || this.value !== '~') {
                    return false;
                }
                const afterTilde = this.end;
                if (afterTilde >= this.input.length) {
                    return false;
                }
                const cp = this.input.codePointAt(afterTilde)!;
                if (!isIdentifierStart(cp)) {
                    return false;
                }
                const rest = this.input.slice(afterTilde);
                const match = IDENT_PART_RE.exec(rest);
                if (!match) {
                    return false;
                }
                let pos = afterTilde + match[0].length;
                while (pos < this.input.length) {
                    const ch = this.input[pos];
                    if (
                        ch === ' ' ||
                        ch === '\t' ||
                        ch === '\r' ||
                        ch === '\n'
                    ) {
                        pos++;
                    } else if (ch === '/' && this.input[pos + 1] === '/') {
                        const nl = this.input.indexOf('\n', pos + 2);
                        pos = nl === -1 ? this.input.length : nl + 1;
                    } else if (ch === '/' && this.input[pos + 1] === '*') {
                        const end = this.input.indexOf('*/', pos + 2);
                        pos = end === -1 ? this.input.length : end + 2;
                    } else {
                        break;
                    }
                }
                return (
                    this.input[pos] === ':' &&
                    !isBindingColon(this.input, pos + 1)
                );
            }

            /** Parses `~name: expression` in `.sl2`. */
            private parseValueBindingStatement(): ShorelineNode {
                const node = this.startNode();
                const tildeStart = this.start;
                this.next(); // consume `~`, now positioned on identifier
                const id = (
                    this.parseIdent as (liberal?: boolean) => Identifier
                )(true);
                const colonStart = this.start;
                this.expect(tokTypes.colon);
                const colonEnd = colonStart + 1;
                if (
                    this.startLoc.column === 0 &&
                    (this.atValueBindingLabel() ||
                        (this.atName() && this.labelColonFollows()))
                ) {
                    this.raise(
                        tildeStart,
                        `\`~${id.name}\`: a value binding needs an expression after \`: \``,
                    );
                }
                const body = this.apart(() => this.parseExpression());
                this.semicolon();
                return this.finishNode<ValueBindingStatement>(
                    Object.assign(node, {
                        body,
                        colonEnd,
                        label: {
                            end: id.end,
                            raw: `~${id.name}`,
                            start: tildeStart,
                        },
                        name: {
                            end: id.end,
                            start: id.start,
                            value: id.name,
                        },
                    }),
                    'ValueBindingStatement',
                );
            }

            /**
             * The identifier immediately after `~` (with no whitespace) when
             * valid as a `.sl2` `~name` value binding reference.
             */
            private valueBindingRefName(): string | null {
                if (this.type !== tokTypes.prefix || this.value !== '~') {
                    return null;
                }
                const afterTilde = this.end;
                if (afterTilde >= this.input.length) {
                    return null;
                }
                const cp = this.input.codePointAt(afterTilde)!;
                if (!isIdentifierStart(cp)) {
                    return null;
                }
                const match = IDENT_PART_RE.exec(this.input.slice(afterTilde));
                if (!match) {
                    return null;
                }
                return valueBindingNameError(match[0]) === null
                    ? match[0]
                    : null;
            }

            parseMaybeUnary(
                ...args: Parameters<ParserInternals['parseMaybeUnary']>
            ): ShorelineNode {
                if (sl2 && this.valueBindingRefName() !== null) {
                    const [refDestructuringErrors, , incDec, forInit] = args;
                    const startPos = this.start;
                    const startLoc = this.startLoc;
                    let expr = this.parseExprSubscripts(
                        refDestructuringErrors,
                        forInit,
                    );
                    if (this.checkExpressionErrors(refDestructuringErrors)) {
                        return expr;
                    }
                    while (
                        this.type === tokTypes.incDec &&
                        !this.canInsertSemicolon()
                    ) {
                        const node = this.startNodeAt(startPos, startLoc);
                        Object.assign(node, {
                            argument: expr,
                            operator: this.value,
                            prefix: false,
                        });
                        this.checkLValSimple(expr);
                        this.next();
                        expr = this.finishNode(node, 'UpdateExpression');
                    }
                    if (!incDec && this.eat(tokTypes.starstar)) {
                        return this.buildBinary(
                            startPos,
                            startLoc,
                            expr,
                            this.parseMaybeUnary(null, false, false, forInit),
                            '**',
                            false,
                        );
                    }
                    return expr;
                }
                return super.parseMaybeUnary(...args);
            }

            parseExprAtom(
                ...args: Parameters<ParserInternals['parseExprAtom']>
            ): ShorelineNode {
                if (sl2 && this.valueBindingRefName() !== null) {
                    const node = this.startNode();
                    this.next(); // consume `~`
                    const id = (
                        this.parseIdent as (liberal?: boolean) => Identifier
                    )(true);
                    return this.finishNode<ValueBindingReference>(
                        Object.assign(node, { name: id.name }),
                        'ValueBindingReference',
                    );
                }
                return super.parseExprAtom(...args);
            }

            checkLValSimple(
                expr: ShorelineNode,
                bindingType?: number,
                checkClashes?: Record<string, boolean>,
            ): void {
                // Allow `~x = ...` / `~x++` to parse as an assignment target so
                // TypeScript reports a clear "Cannot assign to '~x' because it
                // is a constant" diagnostic; still forbid binding patterns.
                if (
                    sl2 &&
                    isValueBindingReference(expr) &&
                    (bindingType === undefined || bindingType === 0)
                ) {
                    return;
                }
                super.checkLValSimple(expr, bindingType, checkClashes);
            }

            /** Disambiguates `{ ... }` in expression position between ObjectExpression and BlockExpression in `.sl2`. */
            parseObj(
                isPattern: boolean,
                refDestructuringErrors?: Record<string, number>,
            ): ShorelineNode {
                if (!sl2 || isPattern) {
                    return super.parseObj(isPattern, refDestructuringErrors);
                }
                const savedErrors = refDestructuringErrors
                    ? { ...refDestructuringErrors }
                    : undefined;
                const attempt = this.attemptReading((abort) => {
                    const localErrors = refDestructuringErrors
                        ? { ...refDestructuringErrors }
                        : {
                              doubleProto: -1,
                              parenthesizedAssign: -1,
                              parenthesizedBind: -1,
                              shorthandAssign: -1,
                              trailingComma: -1,
                          };
                    const obj = super.parseObj(false, localErrors);
                    // `{ a = 1 }` is only valid as an object pattern if about to
                    // become a destructuring target or arrow parameter.
                    if (
                        (localErrors.shorthandAssign ?? -1) >= 0 &&
                        this.type !== tokTypes.eq &&
                        this.type !== tokTypes.comma &&
                        this.type !== tokTypes.parenR &&
                        this.type !== tokTypes.colon
                    ) {
                        abort();
                    }
                    if (refDestructuringErrors) {
                        Object.assign(refDestructuringErrors, localErrors);
                    }
                    return obj;
                });
                if (attempt.node) {
                    return attempt.node;
                }
                if (refDestructuringErrors && savedErrors) {
                    Object.assign(refDestructuringErrors, savedErrors);
                }
                return this.parseBlockExpression();
            }

            /** Parses `{ stmt1; stmt2; lastExpr }` as a `BlockExpression`. */
            private parseBlockExpression(): ShorelineNode {
                const node = this.startNode();
                this.expect(tokTypes.braceL);
                const body: ShorelineNode[] = [];
                while (this.type !== tokTypes.braceR) {
                    if (this.type === tokTypes.braceL) {
                        const stmt = this.startNode();
                        const expression = this.apart(() =>
                            this.parseExpression(),
                        );
                        this.semicolon();
                        body.push(
                            this.finishNode(
                                Object.assign(stmt, { expression }),
                                'ExpressionStatement',
                            ),
                        );
                    } else {
                        body.push(this.parseStatement(null));
                    }
                }
                this.expect(tokTypes.braceR);
                return this.finishNode<BlockExpression>(
                    Object.assign(node, { body }),
                    'BlockExpression',
                );
            }

            /** Whether a name TypeScript gives a token of its own is a label here. */
            private atKeywordLabel(): boolean {
                return (
                    this.type !== tokTypes.name &&
                    this.value !== 'enum' &&
                    this.atName() &&
                    this.labelColonFollows()
                );
            }

            private atName(): boolean {
                return this.acornTypeScript.tokenIsIdentifier(this.type);
            }

            private labelColonFollows(): boolean {
                const next = this.nextTokenStart();
                return (
                    this.input[next] === ':' &&
                    !isBindingColon(this.input, next + 1)
                );
            }

            private parseKeywordLabel(context: string | null): ShorelineNode {
                const node = this.startNode();
                const label = this.parseIdent();
                this.expect(tokTypes.colon);
                return this.parseLabeledStatement(
                    node,
                    label.name,
                    label,
                    context,
                );
            }

            parseSubscript(
                ...args: Parameters<ParserInternals['parseSubscript']>
            ): ShorelineNode {
                const [base, startPos, startLoc, , maybeAsyncArrow] = args;
                if (
                    isIdentifier(base) &&
                    base.name === '$' &&
                    this.type === tokTypes.string &&
                    this.start === base.end
                ) {
                    const node = this.startNodeAt(startPos, startLoc);
                    const rawString = this.input.slice(this.start, this.end);
                    this.next();
                    return this.finishNode<InvalidPatternQuote>(
                        Object.assign(node, { rawString }),
                        'InvalidPatternQuote',
                    );
                }
                const read = (): ShorelineNode => super.parseSubscript(...args);
                return maybeAsyncArrow && this.type === tokTypes.parenL
                    ? this.readingArrow(true, read)
                    : read();
            }

            // Inline bindings

            parseExpression(
                ...args: Parameters<ParserInternals['parseExpression']>
            ): ShorelineNode {
                const isCaseValue =
                    this.start !== this.statementStart &&
                    this.input.slice(this.lastTokStart, this.lastTokEnd) ===
                        'case';
                return this.withColon(isCaseValue, () =>
                    super.parseExpression(...args),
                );
            }

            parseParenItem(node: ShorelineNode): ShorelineNode {
                if (
                    this.type === tokTypes.colon &&
                    isBindingColon(this.input, this.end)
                ) {
                    return node;
                }
                return super.parseParenItem(node);
            }

            parseMaybeAssignOrigin(
                forInit?: boolean | string,
                errors?: unknown,
                afterLeft?: unknown,
            ): ShorelineNode {
                const { start, startLoc } = this;
                const left = super.parseMaybeAssignOrigin(
                    forInit,
                    errors,
                    afterLeft,
                );
                if (this.type !== tokTypes.colon) {
                    return left;
                }
                const readBinding = (
                    id: ShorelineNode,
                    typeAnnotation: ShorelineNode | null,
                ): ShorelineNode => {
                    const node = this.startNodeAt(start, startLoc);
                    const operatorStart = this.start;
                    this.next();
                    const operatorEnd = this.end;
                    this.expect(tokTypes.eq);
                    const right = this.parseMaybeAssign(forInit);
                    return this.finishNode<InlineBindingExpression>(
                        Object.assign(node, {
                            id,
                            typeAnnotation,
                            operatorStart,
                            operatorEnd,
                            right,
                        }),
                        'InlineBindingExpression',
                    );
                };

                if (isBindingColon(this.input, this.end)) {
                    const hasType =
                        left.type === 'TSTypeCastExpression' &&
                        !openNode(left.expression).optional;
                    return hasType
                        ? readBinding(left.expression, left.typeAnnotation)
                        : readBinding(left, null);
                }
                if (
                    !isIdentifier(left) ||
                    left.start !== start ||
                    start === this.statementStart ||
                    this.untypedNames.has(left.start) ||
                    !this.bindingAhead() ||
                    !this.mayReread
                ) {
                    return left;
                }
                const attempt = this.attemptReading((abort) => {
                    const typeAnnotation = this.apart(() =>
                        this.tsParseTypeAnnotation(),
                    );
                    if (
                        this.type !== tokTypes.colon ||
                        !isBindingColon(this.input, this.end)
                    ) {
                        abort();
                    }
                    const node = readBinding(left, typeAnnotation);
                    if (this.awaitsColon && this.type !== tokTypes.colon) {
                        abort();
                    }
                    return node;
                });
                if (attempt.node && this.awaitsColon) {
                    this.typedNames.push(left.start);
                }
                return attempt.node ?? left;
            }

            toAssignable(
                ...args: Parameters<ParserInternals['toAssignable']>
            ): ShorelineNode {
                const [node] = args;
                if (isInlineBindingExpression(node)) {
                    this.unexpected(node.operatorStart);
                }
                if (sl2 && isValueBindingReference(node)) {
                    return node;
                }
                return super.toAssignable(...args);
            }

            tsTryParseIndexSignature(
                node: BaseNode,
            ): ShorelineNode | undefined {
                const read = (): ShorelineNode | undefined =>
                    super.tsTryParseIndexSignature(node);
                // `[name := value]` starts like `[name: Type]`.
                return this.type === tokTypes.bracketL && this.bindingAhead()
                    ? (this.tryParse((abort) => read() ?? abort()).node ??
                          undefined)
                    : read();
            }
        }
        return ShorelineAcornParser as unknown as typeof Parser;
    };
}

export const StrictShorelineParser = Parser.extend(
    tsPlugin(),
    typescriptPlugin,
    lenientPlugin,
    colonPlugin,
    createShorelinePlugin('sl'),
);

export const StrictShorelineV2Parser = Parser.extend(
    tsPlugin(),
    typescriptPlugin,
    lenientPlugin,
    colonPlugin,
    createShorelinePlugin('sl2'),
);
