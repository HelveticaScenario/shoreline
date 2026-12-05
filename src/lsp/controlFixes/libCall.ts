import type { ModuleSchema } from '@modular/core';
import type { DocHints } from './docHints';
import type { LibCallable } from './libIndex';
import { takesSignal, type ApiParam } from './libTypes';
import {
    API_CONTROLS,
    controlRef,
    hintedRef,
    type ParamRef,
} from './paramRefs';
import type { ResolvedCall } from './resolvedCall';

/**
 * A call of a DSL function or method that no module is behind; null for one
 * that takes no signals.
 */
export function libCall(
    { family, name: callee, signature }: LibCallable,
    schemaByName: ReadonlyMap<string, ModuleSchema>,
): ResolvedCall | null {
    if (!signature.some(takesSignal)) {
        return null;
    }
    const controls = API_CONTROLS[family][callee] ?? {};
    const refOf = (
        name: string,
        signal: boolean,
        hints: DocHints,
        required = false,
    ): ParamRef | null => {
        if (!signal) {
            return null;
        }
        const source = controls[name];
        return source
            ? controlRef(name, source, schemaByName)
            : hintedRef(name, hints, required);
    };
    const paramAt = (index: number): ApiParam | undefined => {
        const last = signature.at(-1);
        return signature[index] ?? (last?.rest ? last : undefined);
    };

    return {
        argParam(index) {
            const p = paramAt(index);
            return p ? refOf(p.name, p.signal, p.hints, !p.optional) : null;
        },
        options(index) {
            const members = paramAt(index)?.options;
            return members
                ? new Map(
                      [...members].map(([key, m]) => [
                          key,
                          refOf(key, m.signal, m.hints),
                      ]),
                  )
                : null;
        },
        positionalNames: () => new Set(),
        slot(index, path) {
            const p = paramAt(index);
            const found = p?.slot(path);
            if (!p || !found) {
                return null;
            }
            const members = path.flatMap((s) =>
                'member' in s ? [s.member] : [],
            );
            const [first] = members;
            if (first === undefined) {
                return refOf(p.name, true, p.hints, !p.optional);
            }
            // A direct option member keeps the hints the option object
            // resolves for it, `@param` docs and forwarded ones included.
            const member =
                members.length === 1 && 'member' in path[0]
                    ? p.options?.get(first)
                    : undefined;
            return refOf(
                members[members.length - 1],
                true,
                found.hints ?? member?.hints ?? {},
            );
        },
    };
}
