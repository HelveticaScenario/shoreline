import { bracketPairs, type Token, tokenize } from './tokens';

/** A place in the tokens of a text, which passes over comments. */
export class Cursor {
    /** Text that has no place in the tree, in source order. */
    readonly dropped: Token[] = [];
    /** How many holes the text leaves without writing `_`. */
    gaps = 0;
    protected at = 0;
    /** Where the last token read ends in the text. */
    protected end = 0;
    /** Comments passed over, waiting for the next list they can join. */
    protected comments: Token[] = [];
    protected readonly tokens: readonly Token[];
    protected readonly pairs: ReadonlyMap<number, number>;

    constructor(source: string) {
        this.tokens = tokenize(source);
        this.pairs = bracketPairs(this.tokens);
    }

    /**
     * Whether a list ends at `token`. A bracket that closes something further
     * out ends it too; one that closes nothing does not.
     */
    protected isClose(token: Token, close?: string): boolean {
        if (token.kind === 'end') {
            return true;
        }
        const isCloser =
            token.kind === 'punct' && [')', ']', '}'].includes(token.text);
        return (
            isCloser &&
            close !== undefined &&
            (token.text === close || this.pairs.has(this.indexOf(0)))
        );
    }

    protected close(bracket: string): void {
        if (!this.skip(bracket)) {
            this.gaps += 1;
        }
    }

    protected dropUntil(isEnd: (token: Token) => boolean): void {
        while (this.peek().kind !== 'end' && !isEnd(this.peek())) {
            if (this.isClose(this.peek(), '')) {
                return;
            }
            this.drop();
        }
    }

    protected drop(): void {
        this.dropped.push(this.next());
    }

    protected is(text: string): boolean {
        const token = this.peek();
        return token.text === text && token.kind !== 'str';
    }

    protected skip(text: string): boolean {
        if (!this.is(text)) {
            return false;
        }
        this.next();
        return true;
    }

    /** The index of the token `ahead` places on, passing over comments. */
    protected indexOf(ahead: number): number {
        let index = this.at;
        let left = ahead;
        while (true) {
            const { kind } = this.tokens[index];
            if (kind === 'end' || (kind !== 'comment' && left-- === 0)) {
                return index;
            }
            index += 1;
        }
    }

    protected peek(ahead = 0): Token {
        if (ahead === 0) {
            while (this.tokens[this.at].kind === 'comment') {
                this.comments.push(this.tokens[this.at]);
                this.at += 1;
            }
        }
        return this.tokens[this.indexOf(ahead)];
    }

    protected next(): Token {
        const token = this.peek();
        if (token.kind !== 'end') {
            this.at += 1;
            ({ end: this.end } = token);
        }
        return token;
    }
}
