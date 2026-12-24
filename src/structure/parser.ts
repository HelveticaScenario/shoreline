import { readComments, type Fragment } from './comments';
import { Cursor } from './cursor';
import { BINARY_PRECEDENCE, holds, type Sort, withSafeEscapes } from './kinds';
import { node, type Syntax } from './syntax';
import { insertionEnd, type Token } from './tokens';

/** A stretch of a text, as offsets. */
export interface Span {
    readonly start: number;
    readonly end: number;
}

export interface Parsed {
    readonly patch: Syntax;
    /** Text that has no place in the tree, in source order. */
    readonly dropped: readonly Token[];
    /** How many holes the text leaves without writing `_`. */
    readonly gaps: number;
    /** Where each piece of the patch is in the text. */
    readonly spans: ReadonlyMap<Syntax, Span>;
}

/** Words that declare a name. Which one it is follows from the other lines. */
const DECLARATION_WORDS = new Set(['const', 'let', 'var']);

/**
 * Reads any text as a patch. It never fails: whatever is missing is a hole,
 * brackets left open are closed, and what fits nowhere is in `dropped`.
 */
export function parsePatch(source: string): Parsed {
    const parser = new Parser(source);
    const items = parser.items('item');
    return {
        dropped: parser.dropped,
        gaps: parser.gaps,
        patch: node('patch', '', { items }),
        spans: parser.spans,
    };
}

/** Reads text as the members of one kind of list, as a comment holds them. */
export function parseMembers(source: string, sort: Sort): Fragment {
    const parser = new Parser(source);
    const members = parser.members(sort);
    return {
        isWhole: parser.dropped.length === 0 && parser.gaps === 0,
        members,
    };
}

class Parser extends Cursor {
    readonly spans = new Map<Syntax, Span>();

    /** Reads a piece of the patch and notes where it is. */
    private placed<T extends Syntax | null>(read: () => T): T {
        const { start } = this.peek();
        const piece = read();
        if (piece && !this.spans.has(piece)) {
            this.spans.set(piece, { end: this.end, start });
        }
        return piece;
    }

    /** Members of `sort` up to the end of the text. */
    members(sort: Sort): Syntax[] {
        switch (sort) {
            case 'step': {
                const steps = this.steps();
                this.dropUntil(() => false);
                return steps;
            }
            case 'arg':
                return this.list(sort, () => this.arg());
            case 'member':
                return this.list(sort, () => this.option());
            default:
                return this.items(sort, undefined, true);
        }
    }

    /**
     * The lines of a patch or a block. One in a block can only give a value to
     * a name the block declares: functions change nothing outside themselves.
     * `isPart` text stands among lines that may declare its names.
     */
    items(sort: Sort, close?: string, isPart = false): Syntax[] {
        const items: Syntax[] = [];
        const declared = new Set<string>();
        while (true) {
            const token = this.peek();
            items.push(...this.takeComments(sort));
            if (this.isClose(token, close)) {
                return items.map((item, i) =>
                    i === 0 && item.gap ? { ...item, gap: false } : item,
                );
            }
            if (this.skip(';') || this.skip(',')) {
                continue;
            }
            const gap = token.breaks > 1;
            const from = this.at;
            const item = this.placed(() =>
                this.item(sort, isPart ? null : declared),
            );
            if (item) {
                if (item.kind === 'decl') {
                    declared.add(item.value);
                }
                const spaced = { ...item, gap };
                this.spans.set(spaced, this.spans.get(item)!);
                items.push(spaced);
            }
            if (this.at === from) {
                this.drop();
            }
        }
    }

    /** A line, below those that declare `declared` in the same list. */
    private item(sort: Sort, declared: Set<string> | null): Syntax | null {
        const isDeclaration = DECLARATION_WORDS.has(this.peek().text);
        if (isDeclaration || this.is('return')) {
            this.next();
        }
        const token = this.peek();
        const after = this.peek(1);
        const value = token.text === '_' ? '' : token.text;
        if (token.kind === 'name' && (!value || holds('decl', value))) {
            if (after.text === ':' && (isDeclaration || sort === 'item')) {
                this.next();
                this.next();
                if (isDeclaration) {
                    this.type('=');
                    this.skip('=');
                }
                const kind = isDeclaration ? 'decl' : 'track';
                return node(kind, value, { body: this.need() });
            }
            const canAssign =
                sort === 'item' || !value || (declared?.has(value) ?? true);
            if (after.text === '=' && (isDeclaration || canAssign)) {
                this.next();
                this.next();
                return node('decl', value, { body: this.need() });
            }
            if (isDeclaration) {
                // `let x` is nothing until the line that gives it a value.
                this.next();
                declared?.add(value);
                return null;
            }
        }
        const expr = this.expr();
        return expr || this.skip('_')
            ? node('run', '', { body: [expr] })
            : null;
    }

    /** An expression, or the hole left where one is missing. */
    private need(): Syntax[] {
        const expr = this.expr();
        if (expr) {
            return [expr];
        }
        if (!this.skip('_')) {
            this.gaps += 1;
        }
        return [];
    }

    private expr(): Syntax | null {
        return this.placed(() => this.anyExpr());
    }

    private anyExpr(): Syntax | null {
        const token = this.peek();
        if (this.startsLambda()) {
            const params =
                token.text === '('
                    ? this.params()
                    : [node('param', this.next().text)];
            this.next();
            return node('lambda', '', { body: this.body(), params });
        }
        const value = token.text === '_' ? '' : token.text;
        if (this.peek(1).text === ':=' && (!value || holds('bind', value))) {
            this.next();
            this.next();
            return node('bind', value, { body: this.need() });
        }
        const test = this.binary(0);
        const isHole = !test && this.is('_') && this.peek(1).text === '?';
        if (isHole) {
            this.next();
        }
        if ((!test && !isHole) || !this.is('?')) {
            return test;
        }
        this.next();
        const then = this.need();
        if (!this.skip(':')) {
            this.gaps += 1;
            return node('cond', '', { test: [test], then });
        }
        return node('cond', '', { else: this.need(), test: [test], then });
    }

    private startsLambda(): boolean {
        const token = this.peek();
        if (token.kind === 'name') {
            return this.peek(1).text === '=>' && holds('param', token.text);
        }
        const close =
            token.text === '(' ? this.pairs.get(this.indexOf(0)) : undefined;
        return close !== undefined && this.tokens[close + 1].text === '=>';
    }

    private body(): Syntax[] {
        if (!this.is('{')) {
            return this.need();
        }
        this.next();
        const items = this.items('statement', '}');
        this.close('}');
        return [node('block', '', { items })];
    }

    private params(): Syntax[] {
        this.next();
        const params = this.list('param', () => this.param('param'), ')');
        this.close(')');
        return params;
    }

    private param(sort: 'param' | 'field'): Syntax | null {
        const token = this.peek();
        let kind: 'param' | 'unpack' = 'param';
        let items: Syntax[] = [];
        if (sort === 'param' && this.skip('{')) {
            kind = 'unpack';
            items = this.list('field', () => this.param('field'), '}');
            this.close('}');
        } else if (token.kind === 'name' && holds('param', token.text)) {
            this.next();
        } else {
            return null;
        }
        this.skip('?');
        if (this.skip(':')) {
            this.type(',', ')', '}', '=');
        }
        const value = kind === 'param' ? token.text : '';
        const fallback = this.skip('=') ? this.need() : [];
        return node(kind, value, { default: fallback, items });
    }

    /** Passes over a type annotation, up to one of `stops`. */
    private type(...stops: string[]): void {
        while (
            this.peek().kind !== 'end' &&
            !stops.includes(this.peek().text)
        ) {
            const close = this.pairs.get(this.indexOf(0));
            this.next();
            if (close !== undefined && close > this.at) {
                this.at = close + 1;
            }
        }
    }

    private binary(level: number): Syntax | null {
        const { start } = this.peek();
        let left = this.placed(() => this.unary());
        while (true) {
            const op = this.peek().text;
            const isHole =
                !left && this.is('_') && this.precedence(this.peek(1)) > level;
            if (isHole) {
                this.next();
            }
            const operator = isHole ? this.peek().text : op;
            const precedence = this.precedence(this.peek());
            if (precedence <= level) {
                return left;
            }
            if (!left && !isHole) {
                this.gaps += 1;
            }
            this.next();
            // `**` groups to the right, every other operator to the left.
            const right = this.binary(
                operator === '**' ? precedence - 1 : precedence,
            );
            if (!right && !this.skip('_')) {
                this.gaps += 1;
            }
            left = node('binary', operator, { left: [left], right: [right] });
            this.spans.set(left, { end: this.end, start });
        }
    }

    private precedence({ kind, text }: Token): number {
        return kind === 'punct' && Object.hasOwn(BINARY_PRECEDENCE, text)
            ? BINARY_PRECEDENCE[text]
            : -1;
    }

    private unary(): Syntax | null {
        const { kind, text } = this.peek();
        if (kind === 'punct' && holds('unary', text)) {
            this.next();
            const body = this.unary();
            if (!body && !this.skip('_')) {
                this.gaps += 1;
            }
            return node('unary', text, { body: [body] });
        }
        return this.chain();
    }

    private chain(): Syntax | null {
        const head = this.placed(() => this.primary());
        if (!head) {
            const after = this.peek(1).text;
            if (!this.is('_') || !['.', '(', '['].includes(after)) {
                return null;
            }
            this.next();
        }
        const steps = this.steps();
        if (head?.kind === 'chain') {
            return node('chain', '', {
                head: head.slots.head,
                steps: joined([...head.slots.steps, ...steps]),
            });
        }
        return head && steps.length === 0 && !isPrimary(head)
            ? head
            : node('chain', '', { head: [head], steps });
    }

    private primary(): Syntax | null {
        const token = this.peek();
        if (token.kind === 'num') {
            this.next();
            const trimmed = token.text.replace(/^0+(?=\d)/, '');
            return node('num', trimmed);
        }
        if (token.kind === 'str') {
            this.next();
            return quoted(this.sealed(token), '');
        }
        if (token.kind === 'name') {
            const after = this.peek(1);
            if (token.text === '$' && after.text.startsWith('`')) {
                this.next();
                return quoted(this.sealed(this.next()), '$');
            }
            if (!holds('name', token.text)) {
                return null;
            }
            this.next();
            return node('name', token.text);
        }
        if (this.skip('(')) {
            const [inner] = this.need();
            this.dropUntil((t) => t.text === ')');
            this.close(')');
            return inner ?? node('chain');
        }
        if (this.skip('[')) {
            const items = this.list('arg', () => this.arg(), ']');
            this.close(']');
            return node('list', '', { items });
        }
        if (this.skip('{')) {
            const items = this.list('member', () => this.option(), '}');
            this.close('}');
            return node('options', '', { items });
        }
        return null;
    }

    /** The text of a string token, with the closing quote it may lack. */
    private sealed({ closed, text }: Token): string {
        if (closed) {
            return text;
        }
        this.gaps += 1;
        const escaped = /(?:^|[^\\])(?:\\\\)*\\$/.test(text);
        return (escaped ? text.slice(0, -1) : text) + text[0];
    }

    private steps(): Syntax[] {
        const steps: Syntax[] = [];
        while (true) {
            const token = this.peek();
            if (
                this.comments.length > 0 &&
                (token.text === '.' || /^\/\/\s*\./.test(this.comments[0].text))
            ) {
                steps.push(...this.takeComments('step'));
            }
            const step = this.placed(() => this.step());
            if (!step) {
                return steps;
            }
            steps.push(step);
        }
    }

    private step(): Syntax | null {
        if (this.skip('.')) {
            return this.namedStep();
        }
        if (this.skip('(')) {
            return node('call', '', { args: this.args() });
        }
        if (this.skip('[')) {
            const at = this.need();
            this.dropUntil((t) => t.text === ']');
            this.close(']');
            return node('index', '', { at });
        }
        return null;
    }

    private namedStep(): Syntax {
        const token = this.peek();
        const isNamed = token.kind === 'name' && token.breaks === 0;
        if (isNamed) {
            this.next();
        } else {
            this.gaps += 1;
        }
        const value = isNamed && token.text !== '_' ? token.text : '';
        return this.skip('(')
            ? node('method', value, { args: this.args() })
            : node('prop', value);
    }

    private args(): Syntax[] {
        const args = this.list('arg', () => this.arg(), ')');
        this.close(')');
        return args;
    }

    private arg(): Syntax | null {
        if (this.skip('...')) {
            return node('spread', '', { body: this.need() });
        }
        if (this.is(',')) {
            this.gaps += 1;
            return node('arg');
        }
        const expr = this.expr();
        return expr || this.skip('_')
            ? node('arg', '', { body: [expr] })
            : null;
    }

    private option(): Syntax | null {
        if (this.skip('...')) {
            return node('spread', '', { body: this.need() });
        }
        const token = this.peek();
        if (!holds('option', token.text) && token.text !== '_') {
            return null;
        }
        this.next();
        const value = token.text === '_' ? '' : token.text;
        if (this.skip(':')) {
            return node('option', value, { body: this.need() });
        }
        if (holds('decl', value)) {
            const head = [node('name', value)];
            return node('option', value, {
                body: [node('chain', '', { head })],
            });
        }
        this.gaps += 1;
        return node('option', value);
    }

    /** Members parted by commas, up to `close`. */
    private list(
        sort: Sort,
        read: () => Syntax | null,
        close?: string,
    ): Syntax[] {
        const members: Syntax[] = [];
        while (true) {
            const token = this.peek();
            members.push(...this.takeComments(sort));
            if (this.isClose(token, close)) {
                return members;
            }
            const from = this.at;
            const member = this.placed(read);
            if (member) {
                members.push(member);
            }
            if (!this.skip(',') && this.at === from) {
                this.drop();
            }
        }
    }

    private takeComments(sort: Sort): Syntax[] {
        const taken = this.comments;
        this.comments = [];
        if (taken.length === 0 || sort === 'param' || sort === 'field') {
            return [];
        }
        const members = readComments(taken, sort, parseMembers);
        const span = { end: taken.at(-1)!.end, start: taken[0].start };
        members.forEach((member) => this.spans.set(member, span));
        return members;
    }
}

/** The expressions that take steps without parentheses. */
export function isPrimary({ kind }: Syntax): boolean {
    return [
        'list',
        'name',
        'num',
        'options',
        'pattern',
        'str',
        'template',
    ].includes(kind);
}

/** Steps with each property that is called written as a method. */
function joined(steps: readonly Syntax[]): Syntax[] {
    const out: Syntax[] = [];
    for (const step of steps) {
        const before = out.at(-1);
        const isCalled = step.kind === 'call' && !step.off && !before?.off;
        if (isCalled && before?.kind === 'prop') {
            const args = [...step.slots.args];
            out[out.length - 1] = node('method', before.value, { args });
        } else {
            out.push(step);
        }
    }
    return out;
}

/** Text in quotes, split where it inserts values. */
function quoted(raw: string, tag: '' | '$'): Syntax {
    const text = withSafeEscapes(raw);
    const parts: Syntax[] = [];
    if (text.startsWith('`')) {
        const inner = text.slice(1, -1);
        let from = 0;
        let i = 0;
        while (i < inner.length) {
            if (inner[i] === '\\') {
                i += 2;
            } else if (inner.startsWith('${', i)) {
                const end = insertionEnd(inner, i + 2);
                if (i > from) {
                    parts.push(node('chunk', inner.slice(from, i)));
                }
                const code = inner.slice(i + 2, end).replace(/\}$/, '');
                const { members } = parseMembers(code, 'arg');
                parts.push(
                    node('fill', '', { body: members[0]?.slots.body ?? [] }),
                );
                from = end;
                i = end;
            } else {
                i += 1;
            }
        }
        if (parts.length > 0) {
            if (from < inner.length) {
                parts.push(node('chunk', inner.slice(from)));
            }
            return node('template', tag, { parts });
        }
    }
    return tag ? node('pattern', tag + text) : node('str', text);
}
