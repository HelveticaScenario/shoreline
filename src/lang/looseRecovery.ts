import { tokTypes, type Options, type Parser, type TokenType } from 'acorn';
import { LooseParser } from 'acorn-loose';
import { isIdentifierStart } from 'typescript-7/ast/scanner';
import {
    isIdentifier,
    type Identifier,
    type InlineBindingExpression,
    type InvalidPatternQuote,
    type Program,
    type ShorelineNode,
    type SourceSpan,
    type Statement,
    type ValueBindingReference,
    type ValueBindingStatement,
} from './ast';
import { isBindingColon } from './colonPlugin';
import type { PatchDialect } from './dialect';
import type { BaseNode } from './nodeBase';
import { NAME_PART } from './nodeQueries';
import type { AcornError } from './parserInternals';
import { valueBindingNameError } from './trackLabels';

const TILDE_IDENT_RE = new RegExp(`${NAME_PART}+`, 'uy');

interface Token {
    type: TokenType;
    value?: unknown;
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
    semicolon(): void;
    storeCurrentPos(): StartPos;
    startNodeAt(pos: StartPos): BaseNode;
    finishNode<T extends ShorelineNode>(
        node: Omit<T, 'type'>,
        type: T['type'],
    ): T;
    parseIdent(): Identifier;
    parseExpression(noIn?: boolean): ShorelineNode;
    parseStatement(): ShorelineNode;
    parseMaybeUnary(sawUnary?: boolean): ShorelineNode;
    parseExprSubscripts(): ShorelineNode;
    parseExprAtom(): ShorelineNode;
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

/** acorn-loose, with `:=`, `$'...'`, and `.sl2` `~name:` / `~name`. */
class LooseShorelineParser extends Base {
    private readonly sl2: boolean;

    constructor(input: string, options: Options, dialect: PatchDialect) {
        super(input, options);
        this.sl2 = dialect === 'sl2';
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

    private identAfterTilde(): string | null {
        if (this.tok.type !== tokTypes.prefix || this.tok.value !== '~') {
            return null;
        }
        const afterTilde = this.tok.end;
        if (afterTilde >= this.input.length) {
            return null;
        }
        const cp = this.input.codePointAt(afterTilde)!;
        if (!isIdentifierStart(cp)) {
            return null;
        }
        TILDE_IDENT_RE.lastIndex = afterTilde;
        const match = TILDE_IDENT_RE.exec(this.input);
        return match && this.input[afterTilde + match[0].length] !== '\\'
            ? match[0]
            : null;
    }

    private atValueBindingLabel(): boolean {
        const name = this.identAfterTilde();
        if (name === null) {
            return false;
        }
        let pos = this.tok.end + name.length;
        while (pos < this.input.length) {
            const ch = this.input[pos];
            if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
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
        return this.input[pos] === ':' && !isBindingColon(this.input, pos + 1);
    }

    parseStatement(): ShorelineNode {
        if (this.sl2 && this.atValueBindingLabel()) {
            const start = this.storeCurrentPos();
            const tildeStart = this.tok.start;
            this.next(); // consume `~`
            const id = this.parseIdent();
            const colonStart = this.tok.start;
            this.expect(tokTypes.colon);
            const colonEnd = colonStart + 1;
            const body = this.parseExpression();
            this.semicolon();
            const node = this.startNodeAt(start);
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
        return super.parseStatement();
    }

    parseMaybeUnary(sawUnary?: boolean): ShorelineNode {
        if (this.sl2) {
            const name = this.identAfterTilde();
            if (name !== null && valueBindingNameError(name) === null) {
                return this.parseExprSubscripts();
            }
        }
        return super.parseMaybeUnary(sawUnary);
    }

    parseExprAtom(): ShorelineNode {
        if (this.sl2) {
            const name = this.identAfterTilde();
            if (name !== null && valueBindingNameError(name) === null) {
                const start = this.storeCurrentPos();
                this.next(); // consume `~`
                const id = this.parseIdent();
                const node = this.startNodeAt(start);
                return this.finishNode<ValueBindingReference>(
                    Object.assign(node, { name: id.name }),
                    'ValueBindingReference',
                );
            }
        }
        return super.parseExprAtom();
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
    dialect: PatchDialect = 'sl',
): Statement[] | null {
    // Blanks keep every offset and line.
    const blank = source.slice(0, start).replace(/[^\n\r\u2028\u2029]/g, ' ');
    const text = blank + source.slice(start, end);
    let body: Statement[];
    try {
        ({ body } = new LooseShorelineParser(text, options, dialect).parse());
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
