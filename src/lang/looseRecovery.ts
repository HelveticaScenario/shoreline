import { tokTypes, type Options, type Parser, type TokenType } from 'acorn';
import { LooseParser } from 'acorn-loose';
import {
    isIdentifier,
    type InlineBindingExpression,
    type InvalidPatternQuote,
    type Program,
    type ShorelineNode,
    type SourceSpan,
    type Statement,
} from './ast';
import { isBindingColon } from './colonPlugin';
import type { BaseNode } from './nodeBase';
import type { AcornError } from './parserInternals';

interface Token {
    type: TokenType;
    start: number;
    end: number;
}

type StartPos = unknown;

/** The part of acorn-loose's parser the Shoreline syntax builds on. */
interface LooseInternals {
    readonly input: string;
    readonly tok: Token;
    next(): void;
    readToken(): Token;
    resetTo(pos: number): void;
    lineEnd(pos: number): number;
    expect(type: TokenType): boolean | undefined;
    storeCurrentPos(): StartPos;
    startNodeAt(pos: StartPos): BaseNode;
    finishNode<T extends ShorelineNode>(
        node: Omit<T, 'type'>,
        type: T['type'],
    ): T;
    parseMaybeAssign(noIn?: boolean): ShorelineNode;
    parseSubscripts(
        base: ShorelineNode,
        start: StartPos,
        ...rest: unknown[]
    ): ShorelineNode;
    parse(): Program;
}

const Base = LooseParser as unknown as {
    new (input: string, options: Options): LooseInternals;
    BaseParser: typeof Parser;
};

/** acorn-loose, with `:=` and `$'...'`. */
class LooseShorelineParser extends Base {
    /** An error at the end of the text would have it read from past there. */
    resetTo(pos: number): void {
        super.resetTo(Math.min(pos, this.input.length));
    }

    /** Reads on from the next line after an error that acorn-loose throws. */
    readToken(): Token {
        try {
            return super.readToken();
        } catch (error) {
            if (!(error instanceof SyntaxError)) {
                throw error;
            }
            this.resetTo(this.lineEnd((error as AcornError).raisedAt));
            return this.readToken();
        }
    }

    parseMaybeAssign(noIn?: boolean): ShorelineNode {
        const start = this.storeCurrentPos();
        const left = super.parseMaybeAssign(noIn);
        if (
            this.tok.type !== tokTypes.colon ||
            !isBindingColon(this.input, this.tok.end)
        ) {
            return left;
        }
        const node = this.startNodeAt(start);
        const operatorStart = this.tok.start;
        this.next();
        const operatorEnd = this.tok.end;
        this.expect(tokTypes.eq);
        const right = this.parseMaybeAssign(noIn);
        return this.finishNode<InlineBindingExpression>(
            Object.assign(node, {
                id: left,
                typeAnnotation: null,
                operatorStart,
                operatorEnd,
                right,
            }),
            'InlineBindingExpression',
        );
    }

    parseSubscripts(
        base: ShorelineNode,
        start: StartPos,
        ...rest: unknown[]
    ): ShorelineNode {
        const { tok } = this;
        if (
            !isIdentifier(base) ||
            base.name !== '$' ||
            tok.type !== tokTypes.string ||
            tok.start !== base.end
        ) {
            return super.parseSubscripts(base, start, ...rest);
        }
        const rawString = this.input.slice(tok.start, tok.end);
        const node = this.startNodeAt(start);
        this.next();
        return super.parseSubscripts(
            this.finishNode<InvalidPatternQuote>(
                Object.assign(node, { rawString }),
                'InvalidPatternQuote',
            ),
            start,
            ...rest,
        );
    }
}

/**
 * The statements of a span that does not parse, as far as they can be read.
 * Each is marked `loose`. Null for code nested deeper than the call stack.
 */
export function parseLoosely(
    source: string,
    { start, end }: SourceSpan,
    options: Options,
): Statement[] | null {
    // Blanks keep every offset and line.
    const blank = source.slice(0, start).replace(/[^\n\r\u2028\u2029]/g, ' ');
    const text = blank + source.slice(start, end);
    let body: Statement[];
    try {
        ({ body } = new LooseShorelineParser(text, options).parse());
    } catch (error) {
        if (error instanceof RangeError) {
            return null;
        }
        throw error;
    }
    for (const statement of body) {
        statement.loose = true;
    }
    return body;
}
