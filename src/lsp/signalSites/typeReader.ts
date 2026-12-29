import {
    TypeFlags,
    type Checker,
    type Symbol as RemoteSymbol,
    type Type,
} from 'typescript-7/async';
import {
    isInlineBindingExpression,
    signedNumericLiteral,
    type ShorelineNode,
} from '@shoreline/lang';
import { PLAIN_TYPE_FLAGS, type CheckerContext } from '../checker';
import { RemoteNodes } from '../remoteNodes';
import type { TypeFacts } from './types';

/** What a value of unknown type reads as: anything, so the walk goes on. */
export const ANY_TYPE: TypeFacts = {
    nullish: false,
    output: false,
    plain: false,
    unknown: true,
};

const PLAIN_DATA: TypeFacts = { ...ANY_TYPE, plain: true, unknown: false };

/** The facts of `checker`'s types, each read once. */
function factsReader(checker: Checker): (type: Type) => Promise<TypeFacts> {
    const known = new Map<number, TypeFacts>();
    const names = new Map<RemoteSymbol, Promise<string>>();
    const nameOf = (symbol: RemoteSymbol): Promise<string> => {
        let name = names.get(symbol);
        if (!name) {
            // A lib declaration is global; its name drops that prefix.
            name = checker
                .getFullyQualifiedName(symbol)
                .then((full) => full.replace(/^global\./, ''));
            names.set(symbol, name);
        }
        return name;
    };
    const isArray = async (type: Type): Promise<boolean> =>
        type.isTypeReference() &&
        ['Array', 'ReadonlyArray'].includes(
            (await (await type.getTarget()).getSymbol())?.name ?? '',
        );
    const membersOf = async (type: Type): Promise<Partial<TypeFacts>> => {
        if (type.isUnionType()) {
            const types = (await type.getTypes()) ?? [];
            return { union: await Promise.all(types.map(factsOf)) };
        }
        if (type.isTupleType() || (await isArray(type))) {
            const types = type.isTypeReference()
                ? await checker.getTypeArguments(type)
                : [];
            return { elements: await Promise.all(types.map(factsOf)) };
        }
        return {};
    };
    const factsOf = async (type: Type): Promise<TypeFacts> => {
        const seen = known.get(type.id);
        if (seen) {
            return seen;
        }
        // Filled in place, so a type that contains itself finds this entry.
        const facts: TypeFacts = {
            nullish:
                (type.flags & (TypeFlags.Undefined | TypeFlags.Null)) !== 0,
            output: false,
            plain: (type.flags & PLAIN_TYPE_FLAGS) !== 0,
            unknown: (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) !== 0,
        };
        known.set(type.id, facts);
        if (facts.plain || facts.unknown) {
            return facts;
        }
        const readName = async () => {
            const [symbol, alias] = await Promise.all([
                type.getSymbol(),
                type.getAliasSymbol(),
            ]);
            const named = alias ?? symbol;
            facts.symbol = symbol?.name;
            facts.name = named && (await nameOf(named));
        };
        const has = async (member: string) =>
            (await checker.getPropertyOfType(type, member)) !== undefined;
        const readMembers = async () => {
            Object.assign(facts, await membersOf(type));
        };
        const [mixes, isPicture] = await Promise.all([
            has('track'),
            has('__videoSignal'),
            readName(),
            readMembers(),
        ]);
        facts.output =
            mixes &&
            !isPicture &&
            (facts.union?.every(({ output }) => output) ?? true);
        return facts;
    };
    return factsOf;
}

/** What the type of a value written as a literal tells. */
function writtenFacts(value: ShorelineNode): TypeFacts | null {
    return signedNumericLiteral(value) !== null ||
        value.type === 'TemplateLiteral' ||
        (value.type === 'Literal' &&
            (typeof value.value === 'string' ||
                typeof value.value === 'boolean'))
        ? PLAIN_DATA
        : null;
}

/** Reads the types of values of the patch that `context` checks. */
function typeReader(context: CheckerContext) {
    const { checker } = context;
    const nodes = new RemoteNodes(context);
    const factsOf = factsReader(checker);
    return async (values: readonly ShorelineNode[]): Promise<TypeFacts[]> => {
        const remote = values.map((value) => nodes.of(value));
        const found = remote.filter((node) => node !== undefined);
        const types = await checker.getTypeAtLocation(found);
        const facts = new Map(
            await Promise.all(
                found.map(
                    async (node, i) => [node, await factsOf(types[i])] as const,
                ),
            ),
        );
        return remote.map((node) => (node && facts.get(node)) ?? ANY_TYPE);
    };
}

/** Walks can need no more rounds of questions than this many. */
const MAX_ROUNDS = 12;

/**
 * What `walk` finds, given the types of the values it asks about. It asks its
 * questions of answers fetched so far; what it could not yet ask is fetched,
 * and it runs again until it asks nothing new. `withChecker` is called only
 * when there is something to ask.
 */
export async function walkWithTypes<T>(
    walk: (typeOf: (value: ShorelineNode) => TypeFacts) => T,
    withChecker: (
        ask: (context: CheckerContext) => Promise<void>,
    ) => Promise<void>,
): Promise<T> {
    const known = new Map<ShorelineNode, TypeFacts>();
    let asked = new Set<ShorelineNode>();
    const typeOf = (value: ShorelineNode): TypeFacts => {
        if (isInlineBindingExpression(value)) {
            return typeOf(value.right);
        }
        const facts = known.get(value) ?? writtenFacts(value);
        if (facts) {
            return facts;
        }
        asked.add(value);
        return ANY_TYPE;
    };
    let found = walk(typeOf);
    if (asked.size > 0) {
        await withChecker(async (context) => {
            const read = typeReader(context);
            for (let round = 1; asked.size > 0 && round < MAX_ROUNDS; round++) {
                const values = [...asked];
                asked = new Set();
                const facts = await read(values);
                values.forEach((value, i) => known.set(value, facts[i]));
                found = walk(typeOf);
            }
        });
    }
    return found;
}
