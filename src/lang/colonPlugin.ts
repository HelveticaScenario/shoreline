import { tokTypes, type Parser, type Position } from 'acorn';
import type { ConditionalExpression, ShorelineNode } from './ast';
import type { BaseNode } from './nodeBase';
import type {
    ParseAttempt,
    ParserConstructor,
    ParserInternals,
} from './parserInternals';

/** Whether the colon ending at `colonEnd` is the colon of a `:=`. */
export function isBindingColon(input: string, colonEnd: number): boolean {
    if (input.charCodeAt(colonEnd) !== 61 /* = */) {
        return false;
    }
    const next = input.charCodeAt(colonEnd + 1);
    return next !== 61 /* == */ && next !== 62; /* => */
}

/** How many characters of one statement may be read again. */
export const REREAD_LIMIT = 200_000;

/** What the rest of the parser reads of the colons around an expression. */
export interface ColonParser extends ParserInternals {
    /**
     * Whether a `:` must follow what is being read, as it does a ternary's
     * first branch and the value of a `case`.
     */
    awaitsColon: boolean;
    /** Starts of the names read as `name: Type := value` before a `:`. */
    readonly typedNames: number[];
    /** Starts of the names whose `:` is not read as their type's. */
    readonly untypedNames: ReadonlySet<number>;
    /** Whether a statement may still be read in more than one way. */
    readonly mayReread: boolean;
    attemptReading(read: (abort: () => never) => ShorelineNode): ParseAttempt;
    withColon<T>(awaitsColon: boolean, read: () => T): T;
    /** Reads what brackets, a statement or a class separates from a `:`. */
    apart<T>(read: () => T): T;
    bindingAhead(): boolean;
    readingArrow(
        canBeArrow: boolean,
        readGroup: () => ShorelineNode,
    ): ShorelineNode;
}

/** Whether only an arrow function's parameters can read like `group`. */
function holdsTypedName(group: ShorelineNode): boolean {
    const items =
        group.type === 'SequenceExpression'
            ? group.expressions
            : group.type === 'CallExpression'
              ? group.arguments
              : [group];
    return items.some((item) => item.type === 'TSTypeCastExpression');
}

/** Settles which expression a colon belongs to. */
export function colonPlugin(BaseParser: typeof Parser): typeof Parser {
    const Base = BaseParser as unknown as ParserConstructor;

    class ColonAwareParser extends Base implements ColonParser {
        awaitsColon = false;
        readonly typedNames: number[] = [];
        untypedNames: ReadonlySet<number> = new Set();
        /** `awaitsColon` around the parentheses being read, and their start. */
        groupAwaitsColon = false;
        groupStart = -1;
        /** Starts of the parentheses read as a typed arrow's before a `:`. */
        readonly typedArrows = new Set<number>();
        /** Starts of the parentheses whose `:` is not a return type's. */
        readonly untypedArrows = new Set<number>();

        rereadLength = 0;

        get mayReread(): boolean {
            return this.rereadLength < REREAD_LIMIT;
        }

        attemptReading(
            read: (abort: () => never) => ShorelineNode,
        ): ParseAttempt {
            const { start } = this;
            let reached = start;
            const attempt = this.tryParse((abort) => {
                try {
                    return read(abort);
                } finally {
                    reached = this.pos;
                }
            });
            if (!attempt.node) {
                this.rereadLength += reached - start;
            }
            return attempt;
        }

        parseStatement(
            context: string | null,
            topLevel?: boolean,
            exports?: Record<string, boolean>,
        ): ShorelineNode {
            if (topLevel) {
                this.rereadLength = 0;
            }
            return super.parseStatement(context, topLevel, exports);
        }

        withColon<T>(awaitsColon: boolean, read: () => T): T {
            const saved = this.awaitsColon;
            this.awaitsColon = awaitsColon;
            try {
                return read();
            } finally {
                this.awaitsColon = saved;
            }
        }

        apart<T>(read: () => T): T {
            return this.withColon(false, read);
        }

        bindingAhead(): boolean {
            return this.input.includes(':=', this.end);
        }

        parseExprList(
            ...args: Parameters<ParserInternals['parseExprList']>
        ): ShorelineNode[] {
            return this.apart(() => super.parseExprList(...args));
        }

        parseObj(
            ...args: Parameters<ParserInternals['parseObj']>
        ): ShorelineNode {
            return this.apart(() => super.parseObj(...args));
        }

        parseClass(
            ...args: Parameters<ParserInternals['parseClass']>
        ): ShorelineNode {
            return this.apart(() => super.parseClass(...args));
        }

        parseFunctionParams(node: BaseNode): unknown {
            return this.apart(() => super.parseFunctionParams(node));
        }

        parseConditional(
            test: ShorelineNode,
            startPos: number,
            startLoc: Position,
            forInit?: boolean | string,
        ): ShorelineNode {
            if (this.type !== tokTypes.question) {
                return test;
            }
            const read = (): ShorelineNode => {
                this.next();
                const node = this.startNodeAt(startPos, startLoc);
                const consequent = this.withColon(true, () =>
                    this.parseMaybeAssign(),
                );
                this.expect(tokTypes.colon);
                const alternate = this.parseMaybeAssign(forInit);
                return this.finishNode<ConditionalExpression>(
                    Object.assign(node, { test, consequent, alternate }),
                    'ConditionalExpression',
                );
            };
            if (!this.bindingAhead() || !this.mayReread) {
                return read();
            }
            const typedBefore = this.typedNames.length;
            const untypedBefore = this.untypedNames;
            const readUntyping = (names: readonly number[]): ParseAttempt => {
                this.typedNames.length = typedBefore;
                this.untypedNames = new Set([...untypedBefore, ...names]);
                return this.attemptReading((abort) => {
                    const node = read();
                    const cutShort =
                        this.type === tokTypes.arrow ||
                        (this.awaitsColon && this.type !== tokTypes.colon);
                    if (cutShort && this.typedNames.length > typedBefore) {
                        abort();
                    }
                    return node;
                });
            };
            // `x ? a ? b : c := 1 : d` needs the colon that gave `b` a type.
            const tried = new Set<string>();
            const search = (untyped: readonly number[]): ParseAttempt => {
                tried.add(String(untyped));
                const first = readUntyping(untyped);
                const typed = this.typedNames.slice(typedBefore);
                let found = first;
                for (const name of typed.sort((a, b) => b - a)) {
                    const names = [...untyped, name].sort((a, b) => a - b);
                    if (
                        !found.node &&
                        this.mayReread &&
                        !tried.has(String(names))
                    ) {
                        found = search(names);
                    }
                }
                return found.node ? found : first;
            };
            const attempt = search([]);
            if (!attempt.node) {
                this.typedNames.length = typedBefore;
                this.untypedNames = untypedBefore;
                if (attempt.error) {
                    throw attempt.error;
                }
                return read();
            }
            // This ternary settles only the names it holds.
            this.untypedNames = new Set(
                [...this.untypedNames].filter(
                    (start) => start < this.start || untypedBefore.has(start),
                ),
            );
            if (!this.awaitsColon) {
                this.typedNames.length = typedBefore;
            }
            return attempt.node;
        }

        parseParenAndDistinguishExpression(
            canBeArrow: boolean,
            forInit?: boolean | string,
        ): ShorelineNode {
            const parenStart = this.start;
            const node = this.readingArrow(canBeArrow, () =>
                super.parseParenAndDistinguishExpression(canBeArrow, forInit),
            );
            // An arrow function starts at its own parameters' parenthesis.
            if (node.start > parenStart) {
                node.extra = {
                    ...node.extra,
                    parenEnd: this.lastTokEnd,
                    parenStart,
                };
            }
            return node;
        }

        /**
         * Reads from a parenthesis that may hold an arrow function's parameters.
         * Where a `:` must follow, `(a): b => c` is a typed arrow function only
         * if one does; otherwise its colon is the one that must follow.
         */
        readingArrow(
            canBeArrow: boolean,
            readGroup: () => ShorelineNode,
        ): ShorelineNode {
            const { awaitsColon, groupAwaitsColon, groupStart, start } = this;
            const read = (): ShorelineNode => {
                this.groupAwaitsColon = awaitsColon;
                this.groupStart = start;
                try {
                    return this.apart(readGroup);
                } finally {
                    this.groupAwaitsColon = groupAwaitsColon;
                    this.groupStart = groupStart;
                }
            };
            if (!canBeArrow || !awaitsColon || !this.mayReread) {
                return read();
            }
            let typed = false;
            const attempt = this.attemptReading((abort) => {
                const node = read();
                typed =
                    node.type === 'ArrowFunctionExpression' &&
                    Boolean(node.returnType);
                if (typed && this.type !== tokTypes.colon) {
                    abort();
                }
                return node;
            });
            if (attempt.node) {
                return attempt.node;
            }
            if (!typed && !this.typedArrows.delete(start)) {
                throw attempt.error;
            }
            this.untypedArrows.add(start);
            try {
                const group = read();
                if (typed && holdsTypedName(group)) {
                    this.unexpected();
                }
                return group;
            } finally {
                this.untypedArrows.delete(start);
            }
        }

        shouldParseArrow(params: ShorelineNode[]): boolean {
            return this.readsArrow('shouldParseArrowReturnType', () =>
                super.shouldParseArrow(params),
            );
        }

        shouldParseAsyncArrow(): boolean {
            return this.readsArrow('shouldParseAsyncArrowReturnType', () =>
                super.shouldParseAsyncArrow(),
            );
        }

        private readsArrow(
            returnType:
                | 'shouldParseArrowReturnType'
                | 'shouldParseAsyncArrowReturnType',
            read: () => boolean | undefined,
        ): boolean {
            const hasColon = this.type === tokTypes.colon;
            if (hasColon && this.untypedArrows.has(this.groupStart)) {
                this[returnType] = undefined;
                return false;
            }
            const isArrow = read() ?? false;
            if (hasColon && this.groupAwaitsColon && isArrow) {
                this.typedArrows.add(this.groupStart);
            }
            return isArrow;
        }

        parseParenArrowList(
            ...args: Parameters<ParserInternals['parseParenArrowList']>
        ): ShorelineNode {
            return this.withColon(this.groupAwaitsColon, () =>
                super.parseParenArrowList(...args),
            );
        }

        parseSubscriptAsyncArrow(
            ...args: Parameters<ParserInternals['parseSubscriptAsyncArrow']>
        ): ShorelineNode {
            return this.withColon(this.groupAwaitsColon, () =>
                super.parseSubscriptAsyncArrow(...args),
            );
        }
    }
    return ColonAwareParser as unknown as typeof Parser;
}
