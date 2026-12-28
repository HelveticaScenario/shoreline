import { Parser, tokTypes } from 'acorn';
import { tsPlugin } from '@sveltejs/acorn-typescript';
import {
    isIdentifier,
    isInlineBindingExpression,
    type Identifier,
    type InlineBindingExpression,
    type InvalidPatternQuote,
    type ShorelineNode,
} from './ast';
import { colonPlugin, isBindingColon, type ColonParser } from './colonPlugin';
import { lenientPlugin } from './lenientPlugin';
import { openNode, type BaseNode } from './nodeBase';
import type {
    AcornError,
    ParserConstructor,
    ParserInternals,
} from './parserInternals';
import { startsOwnStatement } from './statementStart';
import { labelTargetMessage } from './trackLabels';
import { typescriptPlugin } from './typescriptPlugin';

function shorelinePlugin(BaseParser: typeof Parser): typeof Parser {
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
                return this.apart(() =>
                    this.atKeywordLabel()
                        ? this.parseKeywordLabel(context)
                        : // What a label may stand before is for the validator.
                          super.parseStatement(
                              context === 'label' ? null : context,
                              topLevel,
                              exports,
                          ),
                );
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
            // A track still to be written, above the next statement.
            if (
                !context &&
                this.startLoc.column === 0 &&
                startsOwnStatement(this.input, this.start)
            ) {
                this.raise(label.start, labelTargetMessage(name));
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
            return this.parseLabeledStatement(node, label.name, label, context);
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
            // An entry still without its comma, on the line above the next.
            if (
                base.type === 'ArrayExpression' &&
                this.type === tokTypes.bracketL &&
                this.input.slice(this.lastTokEnd, this.start).includes('\n')
            ) {
                this.raise(this.start, 'A comma goes between two entries');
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
                this.input.slice(this.lastTokStart, this.lastTokEnd) === 'case';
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
            return super.toAssignable(...args);
        }

        tsTryParseIndexSignature(node: BaseNode): ShorelineNode | undefined {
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
}

export const StrictShorelineParser = Parser.extend(
    tsPlugin(),
    typescriptPlugin,
    lenientPlugin,
    colonPlugin,
    shorelinePlugin,
);
