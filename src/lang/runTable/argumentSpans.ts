import type { ModuleSchema } from '@modular/core';
import { isIdentifier, type ShorelineNode, type SourceSpan } from '../ast';
import { callArguments, isPatternTag, stringLiteral } from '../astLiterals';
import { beforeSpread, elementsOf, forEachArgument } from '../edits/nodeLists';
import { calledModule, schemasByName } from '../moduleNames';
import { propertyName, unwrapAssertions } from '../nodeQueries';
import type { ScopeIndex } from '../scope';
import { spanOf } from '../spans';
import {
    resolveInterpolations,
    type ResolvedInterpolation,
} from './interpolations';
import { readLiteral } from './literals';
import { patternMethodArgs } from './patternChains';

export type CallKind = 'module' | 'pattern' | 'other';

/** Finds the literals given to each call, under the names of its parameters. */
export class ArgumentSpans {
    private readonly found = new Map<
        string,
        { span: SourceSpan; parts: ResolvedInterpolation[] }
    >();

    constructor(
        private readonly scopes: ScopeIndex,
        private readonly schemas: readonly ModuleSchema[],
    ) {}

    /** Each recorded template with named values in it, in source order. */
    get interpolations(): {
        span: SourceSpan;
        parts: ResolvedInterpolation[];
    }[] {
        return [...this.found.values()].sort(
            (a, b) => a.span.start - b.span.start,
        );
    }

    of(call: ShorelineNode): {
        kind: CallKind;
        args: Record<string, SourceSpan>;
    } {
        const spans = new Map<string, SourceSpan>();
        const kind = this.record(call, spans);
        return { args: Object.fromEntries(spans), kind };
    }

    private record(
        call: ShorelineNode,
        spans: Map<string, SourceSpan>,
    ): CallKind {
        if (call.type === 'TaggedTemplateExpression') {
            if (!isPatternTag(call)) {
                return 'other';
            }
            this.add(spans, 'source', call.quasi);
            return 'pattern';
        }
        if (call.type !== 'CallExpression') {
            return 'other';
        }
        const { callee } = call;
        if (isIdentifier(callee) && callee.name === '$grid') {
            // Only a literal with nothing interpolated, so the grid can
            // always write its steps back.
            const [steps, options] = beforeSpread(callArguments(call));
            const literal = steps && unwrapAssertions(steps);
            if (literal && stringLiteral(literal) !== null) {
                spans.set('steps', spanOf(literal));
            }
            const struct = options && gridStructLiteral(options);
            if (struct) {
                spans.set('struct', spanOf(struct));
            }
            return 'pattern';
        }
        const patternArgs =
            isIdentifier(callee) && callee.name === '$'
                ? ['source']
                : patternMethodArgs(call, this.scopes);
        if (patternArgs) {
            const args = beforeSpread(callArguments(call));
            for (const [i, name] of patternArgs.entries()) {
                this.add(spans, name, args[i]);
            }
            return 'pattern';
        }

        // `sig.lpf(...)` is `$lpf`, and `sig.tr808.kick(...)` is `$tr808.kick`.
        const called = calledModule(callee, this.scopes, (name, receiver) => {
            const schema = schemasByName(this.schemas).get(name);
            return !receiver || schema?.positionalArgs?.length ? schema : null;
        });
        if (!called) {
            return 'other';
        }
        // A chained call's receiver is the module's first argument.
        const names = (called.module.positionalArgs ?? [])
            .slice(called.receiver ? 1 : 0)
            .map((arg) => arg.name);
        forEachArgument(call, names, (name, value, field) => {
            const array = unwrapAssertions(value);
            if (!field && array.type === 'ArrayExpression') {
                // A name holding an array gives the array itself.
                for (const [i, item] of beforeSpread(
                    elementsOf(array),
                ).entries()) {
                    this.add(spans, `${name}.${i}`, item);
                }
            } else if (!field || name !== 'id') {
                this.add(spans, name, value);
            }
        });
        return 'module';
    }

    private add(
        spans: Map<string, SourceSpan>,
        name: string,
        node: ShorelineNode | null | undefined,
    ): void {
        const literal = node && readLiteral(node, this.scopes)?.literal;
        if (!literal) {
            return;
        }
        const span = spanOf(literal);
        spans.set(name, span);
        const parts = resolveInterpolations(literal, this.scopes);
        if (parts.length > 0) {
            this.found.set(`${span.start}:${span.end}`, { parts, span });
        }
    }
}

/** The struct of a `$grid`'s options, when it is a literal with nothing
 *  interpolated. */
function gridStructLiteral(options: ShorelineNode): ShorelineNode | null {
    const object = unwrapAssertions(options);
    if (object.type !== 'ObjectExpression') {
        return null;
    }
    for (const field of object.properties) {
        if (field.type === 'Property' && propertyName(field) === 'struct') {
            const value = unwrapAssertions(field.value);
            return stringLiteral(value) === null ? null : value;
        }
    }
    return null;
}
