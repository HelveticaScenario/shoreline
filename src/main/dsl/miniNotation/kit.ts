/**
 * Kits: patterns of named hits, each symbol playing a lane of its own.
 *
 * `.kit(symbols)` resolves every word of the pattern's value sources to the
 * `{ Kit: lane }` atom of its symbol, by its text, so the engine never sees a
 * symbol. Structure and number arguments (`.struct`, `.fast` factors) stay
 * as they are.
 */

import { MiniParseError } from './parser';
import type { PatternPayload } from './index';

/** The kit `.kit()` plays when given no symbols; `DEFAULT_KIT` in the pattern crate lists the same hits. */
export const DEFAULT_KIT = [
    'bd',
    'sd',
    'ch',
    'oh',
    'cp',
    'rs',
    'lt',
    'ht',
    'mt',
    'cr',
    'rd',
    'cb',
    'sh',
    'ma',
    'cl',
    'pc',
];

/** The most symbols a kit holds. */
const MAX_KIT_SYMBOLS = 16;

const SYMBOL = /^[a-zA-Z][a-zA-Z0-9]*$/;

/** `symbols` checked as a kit: words, unique, at least one. */
export function kitSymbolsArg(symbols: unknown): string[] {
    if (
        !Array.isArray(symbols) ||
        !symbols.every((s): s is string => typeof s === 'string')
    ) {
        throw new MiniParseError(
            "kit() expects an array of symbols, like ['bd', 'sd']",
        );
    }
    if (symbols.length === 0 || symbols.length > MAX_KIT_SYMBOLS) {
        throw new MiniParseError(
            `a kit holds 1 to ${MAX_KIT_SYMBOLS} symbols, got ${symbols.length}`,
        );
    }
    for (const [i, symbol] of symbols.entries()) {
        if (!SYMBOL.test(symbol)) {
            throw new MiniParseError(
                `kit symbol '${symbol}' must be a letter then letters and digits`,
            );
        }
        if (symbols.indexOf(symbol) !== i) {
            throw new MiniParseError(`kit symbol '${symbol}' is given twice`);
        }
    }
    return [...symbols];
}

/**
 * Give `root`, the `$cycle` playing a kit, its `.k`: each symbol's lane by
 * name, so `seq.k.sd` is `seq[1]` with every output. Its lanes are made on
 * first read.
 */
export function attachKitLanes(root: object, symbols: readonly string[]): void {
    const lanes = {};
    symbols.forEach((symbol, lane) => {
        Object.defineProperty(lanes, symbol, {
            enumerable: true,
            get: () => (root as Record<number, unknown>)[lane],
        });
    });
    Object.defineProperty(root, 'k', { value: Object.freeze(lanes) });
}

/** The symbols of the kit `pattern` plays; none unless it is a kit. */
export function kitSymbols(
    pattern: PatternPayload,
): readonly string[] | undefined {
    switch (pattern.__kind) {
        case 'KitPattern':
            return pattern.symbols;
        case 'FastPattern':
        case 'SlowPattern':
        case 'StructPattern':
        case 'BeatPattern':
            return kitSymbols(pattern.pattern);
        case 'ArrangePattern':
            return kitSymbols(pattern.sections[0].pattern);
        default:
            return undefined;
    }
}

/** `pattern` with every word of its value sources resolved in `symbols`. */
export function resolveKit(
    pattern: PatternPayload,
    symbols: readonly string[],
): PatternPayload {
    switch (pattern.__kind) {
        case 'ParsedPattern':
            return {
                ...pattern,
                ast: resolveKitAst(pattern.ast, pattern.source, symbols),
            };
        case 'FastPattern':
        case 'SlowPattern':
        case 'StructPattern':
        case 'BeatPattern':
            return {
                ...pattern,
                pattern: resolveKit(pattern.pattern, symbols),
            };
        case 'ArrangePattern':
            return {
                ...pattern,
                sections: pattern.sections.map((section) => ({
                    ...section,
                    pattern: resolveKit(section.pattern, symbols),
                })),
            };
        case 'KitPattern':
            throw new MiniParseError('this pattern is already a kit');
        case 'GlidePattern':
        case 'ScalePattern':
        case 'TransPattern':
            throw new MiniParseError(
                'a kit has no pitch: call .kit before .glide, .scale or .trans, or not at all',
            );
    }
}

/**
 * `ast` with each value atom replaced by its symbol's kit atom. A number
 * leaf is a modifier argument (`*2`, `(3,8)`) and stays.
 */
export function resolveKitAst<T>(
    ast: T,
    source: string,
    symbols: readonly string[],
): T {
    if (Array.isArray(ast)) {
        return ast.map((child: unknown) =>
            resolveKitAst(child, source, symbols),
        ) as T;
    }
    if (typeof ast !== 'object' || ast === null) {
        return ast;
    }
    if ('Pure' in ast) {
        const { node, span } = (
            ast as {
                Pure: { node: unknown; span: { start: number; end: number } };
            }
        ).Pure;
        if (typeof node === 'number') {
            return ast;
        }
        const text = source.slice(span.start, span.end);
        const isWord =
            node === 'Truthy' ||
            (typeof node === 'object' &&
                node !== null &&
                ('Word' in node || 'Note' in node));
        if (!isWord) {
            throw new MiniParseError(
                `a kit plays its symbols (${symbols.join(' ')}), not \`${text}\``,
            );
        }
        const lane = symbols.indexOf(text);
        if (lane < 0) {
            throw new MiniParseError(
                `\`${text}\` isn't in the kit: ${symbols.join(' ')}`,
            );
        }
        return { Pure: { node: { Kit: lane }, span } } as T;
    }
    return Object.fromEntries(
        Object.entries(ast).map(([key, child]) => [
            key,
            resolveKitAst(child, source, symbols),
        ]),
    ) as T;
}
