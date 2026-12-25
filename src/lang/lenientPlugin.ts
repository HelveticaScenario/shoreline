import type { Parser } from 'acorn';
import type { FunctionExpression, ShorelineNode } from './ast';
import type { BaseNode } from './nodeBase';
import type { ParserConstructor, ParserInternals } from './parserInternals';

/**
 * Errors about meaning rather than syntax. The tree is whole without them, and
 * the type checker reports each at its own place.
 */
const LEFT_TO_TYPE_CHECKER = new RegExp(
    [
        "^Identifier '#.*' has already been declared",
        '^Argument name clash$',
        '^Redefinition of ',
        '^Unsyntactic (break|continue)$',
        "^Label '.*' is already declared$",
        '^Multiple default clauses$',
        '^Duplicate constructor in the same class$',
        '^super\\(\\) call outside constructor',
        '^let is disallowed as a lexically bound name$',
        '^[gs]etter should have ',
        '^Setter cannot use rest params$',
        "^'readonly' type modifier is only permitted",
        '^Static class blocks cannot have any modifier',
        "^Constructor can't have get/set modifier",
        '^Initializers are not allowed in ambient contexts',
        "^A 'const' initializer in an ambient context must be",
        '^A binding pattern parameter cannot be optional',
        '^A parameter property (is only allowed|may not be declared)',
        '^A required element cannot follow an optional element',
        "^'static' modifier (must precede 'readonly'|cannot be used with 'abstract')",
    ].join('|'),
);

/** Those that neither the type checker's emit nor V8 finds before a run. */
const REFUSED_RUNS = new RegExp(
    [
        "^'new\\.target' can only be used",
        "^('[a-z]+'|The '[a-z]+'|Duplicate|Accessibility) modifier\\b",
        '^(Class methods|Index signatures|Private elements|Private methods) cannot have ',
        "^This member cannot have an 'override' modifier",
        "^(Method|Property) '.*' cannot have an (implementation|initializer) because",
        '^Abstract methods can only appear within an abstract class',
        '^An implementation cannot be declared in ambient contexts',
        '^Type parameters cannot appear on a constructor',
    ].join('|'),
);

/** Errors about the modifier just read, which the parser puts after it. */
const OF_LAST_MODIFIER =
    /^(Duplicate modifier|Accessibility modifier|'[a-z]+' modifier (must precede|cannot be used with))/;

/** For each modifier, those before it that acorn-typescript takes after it. */
const BEFORE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
    ['abstract', new Set(['declare', 'private', 'protected', 'public'])],
    ['accessor', new Set(['declare'])],
    ['readonly', new Set(['declare'])],
    ['static', new Set(['declare'])],
]);

interface Modifier {
    name: string;
    start: number;
}

/** An error of a patch that parses. */
export interface GrammarError {
    pos: number;
    message: string;
}

export interface LenientParser extends ParserInternals {
    /** Errors that keep a patch from running and not from being read. */
    readonly grammarErrors: readonly GrammarError[];
}

/** Reads what strict mode, redeclared names and exports would refuse. */
export function lenientPlugin(BaseParser: typeof Parser): typeof Parser {
    const Base = BaseParser as unknown as ParserConstructor;

    class Lenient extends Base {
        readonly grammarErrors: GrammarError[] = [];
        modifiers: Modifier[] = [];

        // Acorn turns this on for a module and for every class body.
        get strict(): boolean {
            return false;
        }

        set strict(_value: boolean) {}

        raise(pos: number, message: string): void {
            if (!this.isLenientWith(pos, message)) {
                super.raise(pos, message);
            }
        }

        raiseRecoverable(pos: number, message: string): void {
            if (!this.isLenientWith(pos, message)) {
                super.raiseRecoverable(pos, message);
            }
        }

        private isLenientWith(pos: number, message: string): boolean {
            if (LEFT_TO_TYPE_CHECKER.test(message)) {
                return true;
            }
            if (!REFUSED_RUNS.test(message)) {
                return false;
            }
            this.addGrammarError(
                OF_LAST_MODIFIER.test(message) ? this.lastTokStart : pos,
                message,
            );
            return true;
        }

        /** Forgotten again if what is being read turns out to be read wrong. */
        private addGrammarError(pos: number, message: string): void {
            this.parseEffects.append(this.grammarErrors, { message, pos });
        }

        tsParseModifier(
            ...args: Parameters<ParserInternals['tsParseModifier']>
        ): string | undefined {
            const name = super.tsParseModifier(...args);
            if (name !== undefined) {
                this.modifiers.push({ name, start: this.lastTokStart });
            }
            return name;
        }

        tsParseModifiers(
            ...args: Parameters<ParserInternals['tsParseModifiers']>
        ): unknown {
            this.modifiers = [];
            const read = super.tsParseModifiers(...args);
            this.modifiers.forEach(({ name, start }, i) => {
                const after = this.modifiers
                    .slice(0, i)
                    .find((earlier) => BEFORE.get(earlier.name)?.has(name));
                if (after) {
                    this.addGrammarError(
                        start,
                        `'${name}' modifier must precede '${after.name}' modifier.`,
                    );
                }
            });
            return read;
        }

        // acorn-typescript reads the parameter of every class's setter.
        parseMethod(
            ...args: Parameters<ParserInternals['parseMethod']>
        ): FunctionExpression {
            const value = super.parseMethod(...args);
            if (args[4]?.kind === 'set' && value.params.length === 0) {
                super.raise(value.start, 'A setter needs a parameter');
            }
            return value;
        }

        declareName(): void {}

        checkLocalExport(): void {}

        parseVarStatement(node: BaseNode, kind: string): ShorelineNode {
            return super.parseVarStatement(node, kind, true);
        }
    }
    return Lenient as unknown as typeof Parser;
}
