import { BINARY_PRECEDENCE, holds, type Kind, STATEMENT_WORDS } from './kinds';
import { isPrimary } from './parser';
import { isTelling } from './comments';
import { separateNames } from './redeclare';
import type { Syntax } from './syntax';

const WIDTH = 80;
const INDENT = '  ';

/**
 * How a patch is written. `shoreline` is the TypeScript dialect the app
 * compiles, which has no room for holes, code that is off, or notes.
 */
export type Dialect = 'tree' | 'shoreline';

export function printPatch(patch: Syntax, dialect: Dialect = 'tree'): string {
    const { slots } = dialect === 'shoreline' ? separateNames(patch) : patch;
    return new Printer(dialect).lines(slots.items, '');
}

const LAMBDA = 0;
const CONDITION = 1;
const UNARY = 13;
const PRIMARY = 15;

function precedenceOf({ kind, value }: Syntax): number {
    switch (kind) {
        case 'lambda':
        case 'bind':
            return LAMBDA;
        case 'cond':
            return CONDITION;
        case 'binary':
            return BINARY_PRECEDENCE[value];
        case 'unary':
            return UNARY;
        default:
            return PRIMARY;
    }
}

class Printer {
    private readonly flats = new Map<Syntax, string | null>();

    constructor(private readonly dialect: Dialect) {}

    lines(items: readonly Syntax[], indent: string): string {
        const isShoreline = this.dialect === 'shoreline';
        const shown = isShoreline ? items.filter(isLive) : items;
        return shown
            .map((item, i) => {
                const gap = item.gap && i > 0 ? '\n' : '';
                return `${gap}${indent}${this.member(item, indent).trimEnd()}\n`;
            })
            .join('');
    }

    /** A member of a list, commented out when it is off. */
    member(member: Syntax, indent: string, end = ''): string {
        if (member.kind === 'note') {
            return member.value;
        }
        if (!member.off) {
            return this.write(member, indent) + end;
        }
        const written = this.write({ ...member, off: false }, '');
        const text = end ? written : written.trimEnd();
        const isPlain =
            end === '' && !isStep(member.kind) && !isTelling(member);
        return `// ${text}${end}${isPlain ? ';' : ''}`.replaceAll(
            '\n',
            `\n${indent}// `,
        );
    }

    /** `syntax` after `used` characters of a line indented by `indent`. */
    private write(syntax: Syntax, indent: string, used = 0): string {
        const flat = this.flat(syntax);
        return flat !== null && flat.length + indent.length + used <= WIDTH
            ? flat
            : this.broken(syntax, indent, used);
    }

    /** `syntax` on one line, or null when it needs more. */
    private flat(syntax: Syntax): string | null {
        let text = this.flats.get(syntax);
        if (text === undefined) {
            try {
                text = this.text(syntax, (child) => {
                    const inner =
                        child.off || child.kind === 'note'
                            ? null
                            : this.flat(child);
                    if (inner === null) {
                        throw NEEDS_LINES;
                    }
                    return inner;
                });
            } catch (error) {
                if (error !== NEEDS_LINES) {
                    throw error;
                }
                text = null;
            }
            this.flats.set(syntax, text);
        }
        return text;
    }

    private broken(syntax: Syntax, indent: string, used: number): string {
        const { kind, slots, value } = syntax;
        const deeper = indent + INDENT;
        const lead =
            kind === 'track' || kind === 'decl' || kind === 'option'
                ? value.length + 2
                : used;
        const write = (child: Syntax) => this.write(child, indent, lead);
        switch (kind) {
            case 'block':
                return this.block(slots.items, indent);
            case 'call':
                return this.group('(', slots.args, ')', indent);
            case 'chain':
                return this.brokenChain(syntax, indent);
            case 'list':
                return this.group('[', slots.items, ']', indent);
            case 'method':
                return `.${value || '_'}${this.group('(', slots.args, ')', indent)}`;
            case 'options':
                return this.group('{', slots.items, '}', indent);
            case 'cond': {
                const part = (slot: string) =>
                    this.child(slots[slot][0], CONDITION, (child) =>
                        this.write(child, deeper),
                    );
                const test = this.child(slots.test[0], CONDITION + 1, write);
                return `${test}\n${deeper}? ${part('then')}\n${deeper}: ${part('else')}`;
            }
            default:
                return this.text(syntax, write);
        }
    }

    /** `syntax` with each child written by `write`, adding no line breaks. */
    private text(syntax: Syntax, write: (child: Syntax) => string): string {
        const { kind, slots, value } = syntax;
        const isShoreline = this.dialect === 'shoreline';
        const slot = (name: string, least = LAMBDA) =>
            this.child(slots[name][0], least, write);
        const list = (name: string) =>
            (isShoreline ? slots[name].filter(isLive) : slots[name])
                .map(write)
                .join(', ');
        const named = value || '_';
        switch (kind) {
            case 'arg':
                return slot('body');
            case 'binary':
                return this.operation(syntax, write);
            case 'bind':
                return `${named} := ${slot('body')}`;
            case 'block':
                if (slots.items.length === 0) {
                    return '{}';
                }
                throw NEEDS_LINES;
            case 'call':
                return `(${list('args')})`;
            case 'chain': {
                const steps = isShoreline
                    ? slots.steps.filter(isLive)
                    : slots.steps;
                return this.head(syntax, write) + steps.map(write).join('');
            }
            case 'cond':
                return `${slot('test', CONDITION + 1)} ? ${slot('then')} : ${slot('else')}`;
            case 'decl':
                return this.declaration(syntax, write);
            case 'fill':
                return `\${${slot('body')}}`;
            case 'index':
                return `[${slot('at')}]`;
            case 'lambda':
                return `(${list('params')}) => ${this.lambdaBody(syntax, write)}`;
            case 'list':
                return `[${list('items')}]`;
            case 'method':
                return `.${named}(${list('args')})`;
            case 'option': {
                const body = slot('body');
                const isShort = body === value && holds('decl', value);
                return isShort ? value : `${named}: ${body}`;
            }
            case 'options':
                return slots.items.length > 0 ? `{ ${list('items')} }` : '{}';
            case 'param':
                return `${named}${this.fallback(syntax, write)}`;
            case 'patch':
                throw NEEDS_LINES;
            case 'prop':
                return `.${named}`;
            case 'run': {
                const body = slot('body');
                // A line that could carry on the one before it starts anew.
                const [first] = /^[\w$]*/.exec(body)!;
                return /^[([{`+-]/.test(body) || STATEMENT_WORDS.has(first)
                    ? `;(${body})`
                    : body;
            }
            case 'spread':
                return `...${slot('body')}`;
            case 'template':
                return `${value}\`${slots.parts.map(write).join('')}\``;
            case 'track': {
                const body = slot('body');
                // TypeScript reads a `{` after a label as a block.
                const isBlock = isShoreline && body.startsWith('{');
                return `${named}: ${isBlock ? `(${body})` : body}`;
            }
            case 'unary': {
                const body = slot('body', UNARY);
                return value + (body.startsWith(value) ? `(${body})` : body);
            }
            case 'unpack':
                return `{ ${list('items')} }${this.fallback(syntax, write)}`;
            default:
                return named;
        }
    }

    /** The child of a `one` slot, in parentheses if it binds less than `least`. */
    private child(
        child: Syntax | undefined,
        least: number,
        write: (child: Syntax) => string,
    ): string {
        if (!child) {
            return '_';
        }
        const text = write(child);
        return precedenceOf(child) < least ? `(${text})` : text;
    }

    private operation(
        { slots, value }: Syntax,
        write: (child: Syntax) => string,
    ): string {
        const own = BINARY_PRECEDENCE[value];
        const side = (slot: string, least: number) => {
            const child: Syntax | undefined = slots[slot][0];
            // JavaScript takes no `??` beside `&&` or `||`, and no `-a ** b`.
            const isMixed =
                child?.kind === 'binary' &&
                child.value !== value &&
                [child.value, value].includes('??');
            const isPower = child?.kind === 'unary' && value === '**';
            return this.child(
                child,
                isMixed || isPower ? PRIMARY : least,
                write,
            );
        };
        const isRight = value === '**';
        const left = side('left', isRight ? own + 1 : own);
        return `${left} ${value} ${side('right', isRight ? own : own + 1)}`;
    }

    private fallback(
        { slots }: Syntax,
        write: (child: Syntax) => string,
    ): string {
        const [value] = slots.default;
        return value ? ` = ${write(value)}` : '';
    }

    private head({ slots }: Syntax, write: (child: Syntax) => string): string {
        const head: Syntax | undefined = slots.head[0];
        if (!head) {
            return '_';
        }
        const text = write(head);
        const isBare =
            isPrimary(head) && !(head.kind === 'num' && slots.steps.length > 0);
        return isBare ? text : `(${text})`;
    }

    private lambdaBody(
        { slots }: Syntax,
        write: (child: Syntax) => string,
    ): string {
        const body: Syntax | undefined = slots.body[0];
        const text = this.child(body, LAMBDA, write);
        return body?.kind !== 'block' && text.startsWith('{')
            ? `(${text})`
            : text;
    }

    private declaration(
        { slots, value }: Syntax,
        write: (child: Syntax) => string,
    ): string {
        const name = value || '_';
        const body: Syntax | undefined = slots.body[0];
        if (this.dialect === 'shoreline') {
            return `const ${name} = ${this.child(body, LAMBDA, write)}`;
        }
        if (body?.kind !== 'lambda') {
            return `${name} = ${this.child(body, LAMBDA, write)}`;
        }
        const params = body.slots.params.map(write).join(', ');
        return `${name}(${params}) = ${this.lambdaBody(body, write)}`;
    }

    private block(items: readonly Syntax[], indent: string): string {
        const deeper = indent + INDENT;
        if (this.dialect === 'tree') {
            return `{\n${this.lines(items, deeper)}${indent}}`;
        }
        const live = items.filter(isLive);
        const last = live.at(-1);
        if (last?.kind !== 'run') {
            return `{\n${this.lines(live, deeper)}${indent}}`;
        }
        const result = this.child(last.slots.body[0], LAMBDA, (child) =>
            this.write(child, deeper),
        );
        return `{\n${this.lines(live.slice(0, -1), deeper)}${deeper}return ${result}\n${indent}}`;
    }

    private group(
        open: string,
        members: readonly Syntax[],
        close: string,
        indent: string,
    ): string {
        const shown =
            this.dialect === 'shoreline' ? members.filter(isLive) : members;
        if (shown.length === 0) {
            return open + close;
        }
        const deeper = indent + INDENT;
        const hugged = open === '(' ? this.hugged(shown, indent) : null;
        if (hugged !== null) {
            return `(${hugged})`;
        }
        const lines = shown.map(
            (member) => `${deeper}${this.member(member, deeper, ',')}\n`,
        );
        return `${open}\n${lines.join('')}${indent}${close}`;
    }

    /** Arguments on the line of their bracket, where the last can spread out. */
    private hugged(args: readonly Syntax[], indent: string): string | null {
        const last = args.at(-1)!;
        const body: Syntax | undefined = last.slots.body?.[0];
        const inner = body?.kind === 'chain' ? body.slots.head[0] : body;
        const canSpread =
            last.kind === 'arg' &&
            !last.off &&
            (inner?.kind === 'lambda' ||
                ((inner?.kind === 'options' || inner?.kind === 'list') &&
                    body.slots.steps.length === 0));
        const before = args
            .slice(0, -1)
            .map((arg) =>
                arg.off || arg.kind === 'note' ? null : this.flat(arg),
            );
        if (!canSpread || before.includes(null)) {
            return null;
        }
        const start = before.map((arg) => `${arg}, `).join('');
        return start.length + indent.length > WIDTH / 2
            ? null
            : start + this.write(last, indent);
    }

    private brokenChain(syntax: Syntax, indent: string): string {
        const steps =
            this.dialect === 'shoreline'
                ? syntax.slots.steps.filter(isLive)
                : syntax.slots.steps;
        const deeper = indent + INDENT;
        const first = steps.findIndex((step, i) => {
            const isLed =
                step.kind === 'call' ||
                step.kind === 'prop' ||
                (step.kind === 'method' && i === 0 && steps.length === 1);
            return step.off || !isLed;
        });
        const lead = first < 0 ? steps : steps.slice(0, first);
        const rest = first < 0 ? [] : steps.slice(first);
        let text =
            this.head(syntax, (child) => this.write(child, indent)) +
            lead.map((step) => this.write(step, indent)).join('');
        rest.forEach((step, i) => {
            const before: Syntax | undefined = rest[i - 1];
            const isLed =
                before?.kind === 'prop' && !before.off && isLive(step);
            text += isLed ? '' : `\n${deeper}`;
            text += this.member(step, deeper);
        });
        // Whatever follows a comment has to start on a line of its own.
        const last = steps.at(-1);
        return last && !isLive(last) ? `${text}\n${indent}` : text;
    }
}

const NEEDS_LINES = new Error('needs more than one line');

const isStep = (kind: Kind) =>
    ['call', 'index', 'method', 'prop'].includes(kind);

/** Whether a member is part of what plays. */
export const isLive = ({ kind, off }: Syntax) => !off && kind !== 'note';
