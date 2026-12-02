/**
 * Argument Span Analyzer
 *
 * Finds the character span of each literal argument passed to a module
 * factory, the pattern builder `$`, a `.trans` chain link, or a
 * pattern method, keyed by the `line:column` V8 reports for the call so the
 * factory can look its spans up at runtime from `captureSourceLocation()`.
 */
import type { ModuleSchema } from '@modular/core';
import {
    dottedName,
    isIdentifier,
    isNode,
    isPatternTag,
    LineIndex,
    propertyName,
    walkAst,
    type ParseResult,
    type ShorelineNode,
} from '@shoreline/lang';
import type {
    InterpolationResolutionMap,
    SourceSpan,
    SpanRegistry,
} from './sourceAnalysisTypes';
import { findControlCalls } from '../../shared/dsl/controlCalls';
import { callSiteKey, v8CallAnchor } from './astPosition';
import { validateControlCall } from './controlCallValidation';
import {
    isTransCall,
    PATTERN_METHOD_ARGS,
    patternMethodCallName,
} from './patternChains';
import {
    constLiteralOf,
    isTrackableLiteral,
    resolveInterpolations,
    spanOf,
} from './templateInterpolation';

function buildSchemaMap(schemas: ModuleSchema[]): Map<string, ModuleSchema> {
    const map = new Map<string, ModuleSchema>();
    for (const schema of schemas) {
        const camel = schema.name.replace(
            /[^a-zA-Z0-9]+(.)?/g,
            (_match, chr: string | undefined) => (chr ? chr.toUpperCase() : ''),
        );
        map.set(camel, schema);
        map.set(schema.name, schema);
    }
    return map;
}

function chainedSchema(
    callee: ShorelineNode,
    schemaMap: Map<string, ModuleSchema>,
): ModuleSchema | undefined {
    const names: string[] = [];
    let found: ModuleSchema | undefined;
    let node: ShorelineNode = callee;
    while (
        node.type === 'MemberExpression' &&
        node.computed === false &&
        isIdentifier(node.property) &&
        isNode(node.object)
    ) {
        names.unshift(node.property.name);
        node = node.object;
        const schema = schemaMap.get('$' + names.join('.'));
        if (schema?.positionalArgs?.length) {
            found = schema;
        }
    }
    return found;
}

function calledName(call: ShorelineNode): string | null {
    const callee = call.callee;
    if (!isNode(callee)) {
        return null;
    }
    if (isIdentifier(callee)) {
        return callee.name;
    }
    if (
        callee.type === 'MemberExpression' &&
        callee.computed === false &&
        isIdentifier(callee.property)
    ) {
        return callee.property.name;
    }
    return null;
}

/**
 * Walk every call in `parsed` and record the spans of its trackable
 * arguments, with the interpolations each template argument resolves.
 */
export function analyzeArgumentSpans(
    parsed: ParseResult,
    schemas: ModuleSchema[],
    lines = new LineIndex(parsed.source),
): {
    registry: SpanRegistry;
    interpolationResolutions: InterpolationResolutionMap;
} {
    const registry: SpanRegistry = new Map();
    const interpolationResolutions: InterpolationResolutionMap = new Map();
    const schemaMap = buildSchemaMap(schemas);
    const controlKinds = new Map(
        findControlCalls(parsed.program).map((c) => [c.call, c.kind]),
    );

    const record = (
        args: Map<string, SourceSpan>,
        name: string,
        node: ShorelineNode,
    ): boolean => {
        const literal = isTrackableLiteral(node)
            ? node
            : isIdentifier(node)
              ? constLiteralOf(parsed.program, node)
              : null;
        if (!literal) {
            return false;
        }
        const span = spanOf(literal);
        args.set(name, span);
        const resolutions = resolveInterpolations(literal, parsed.program);
        if (resolutions) {
            interpolationResolutions.set(
                `${span.start}:${span.end}`,
                resolutions,
            );
        }
        return true;
    };

    walkAst(parsed.program, (node) => {
        if (node.type === 'TaggedTemplateExpression') {
            if (isPatternTag(node) && isNode(node.quasi)) {
                const argsMap = new Map<string, SourceSpan>();
                record(argsMap, 'source', node.quasi);
                registry.set(callSiteKey(lines, node.quasi.start), {
                    args: argsMap,
                    kind: 'pattern',
                });
            }
            return;
        }
        if (node.type !== 'CallExpression' || !isNode(node.callee)) {
            return;
        }
        const call = node;
        const callee = node.callee;
        const args = (
            Array.isArray(call.arguments) ? call.arguments : []
        ).filter((a): a is ShorelineNode => isNode(a));

        const controlKind = controlKinds.get(call);
        if (controlKind) {
            validateControlCall(call, controlKind, lines);
            return;
        }

        const funcName = calledName(call);
        if (isIdentifier(call.callee) && funcName === '$') {
            const argsMap = new Map<string, SourceSpan>();
            if (args.length < 1 || !record(argsMap, 'source', args[0])) {
                return;
            }
            registry.set(callSiteKey(lines, v8CallAnchor(call)), {
                args: argsMap,
                kind: 'pattern',
            });
            return;
        }

        if (isTransCall(parsed.program, call)) {
            const argsMap = new Map<string, SourceSpan>();
            if (args.length < 1 || !record(argsMap, 'rhs', args[0])) {
                return;
            }
            registry.set(callSiteKey(lines, v8CallAnchor(call)), {
                args: argsMap,
                kind: 'pattern',
            });
            return;
        }

        const patternMethod = patternMethodCallName(parsed.program, call);
        if (patternMethod) {
            const argNames = PATTERN_METHOD_ARGS[patternMethod];
            const argsMap = new Map<string, SourceSpan>();
            for (let i = 0; i < argNames.length && i < args.length; i++) {
                record(argsMap, argNames[i], args[i]);
            }
            if (argsMap.size > 0) {
                registry.set(callSiteKey(lines, v8CallAnchor(call)), {
                    args: argsMap,
                    kind: 'pattern',
                });
            }
            return;
        }

        const fullName = dottedName(callee);
        const direct =
            (fullName !== null ? schemaMap.get(fullName) : undefined) ??
            (isIdentifier(callee) && funcName
                ? schemaMap.get(funcName)
                : undefined);
        const schema = direct ?? chainedSchema(callee, schemaMap);
        if (!schema) {
            return;
        }
        const argsMap = new Map<string, SourceSpan>();

        const positionalArgs = (schema.positionalArgs || []).slice(
            direct ? 0 : 1,
        );
        for (let i = 0; i < positionalArgs.length && i < args.length; i++) {
            const { name } = positionalArgs[i];
            const arg = args[i];
            if (arg.type === 'ArrayExpression' && Array.isArray(arg.elements)) {
                for (let j = 0; j < arg.elements.length; j++) {
                    const element = arg.elements[j];
                    if (!isNode(element)) {
                        continue;
                    }
                    if (element.type === 'SpreadElement') {
                        break;
                    }
                    record(argsMap, `${name}.${j}`, element);
                }
            } else {
                record(argsMap, name, arg);
            }
        }

        const config = args[positionalArgs.length];
        if (
            config &&
            config.type === 'ObjectExpression' &&
            Array.isArray(config.properties)
        ) {
            for (const prop of config.properties) {
                if (
                    !isNode(prop) ||
                    prop.type !== 'Property' ||
                    prop.kind !== 'init' ||
                    prop.method === true
                ) {
                    continue;
                }
                if (prop.shorthand === true && isIdentifier(prop.key)) {
                    if (prop.key.name !== 'id') {
                        record(argsMap, prop.key.name, prop.key);
                    }
                } else if (isNode(prop.value)) {
                    const key = propertyName(prop);
                    if (key !== null && key !== 'id') {
                        record(argsMap, key, prop.value);
                    }
                }
            }
        }

        if (argsMap.size > 0) {
            registry.set(callSiteKey(lines, v8CallAnchor(call)), {
                args: argsMap,
                kind: 'module',
            });
        }
    });

    return { interpolationResolutions, registry };
}
