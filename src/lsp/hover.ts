import type {
    Hover,
    HoverParams,
    MarkupContent,
    Position,
    SignatureHelp,
    SignatureHelpParams,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import {
    bindingNameAt,
    SL_VALUE_PREFIX,
    type AnalyzedBinding,
    type SourceSpan,
} from '@shoreline/lang';
import { HINT_TIMEOUT_MS } from './checker';
import { toPatchRange, type OpenDocumentState } from './documentStore';
import { rangeFromOffsets } from './lspHelpers';
import type { RequestContext } from './serverServices';
import { withoutGeneratedNames } from './tscMessages';
import { askTscAt, bindingAssignment, openDocumentAt } from './tscQuery';

type Documentation = Hover['contents'];

function markdownOf(content: Documentation): string {
    if (typeof content === 'string') {
        return content;
    }
    if (Array.isArray(content)) {
        return content.map(markdownOf).join('\n\n');
    }
    return 'kind' in content
        ? content.value
        : `\`\`\`${content.language}\n${content.value}\n\`\`\``;
}

export function rewrittenDocs(
    { services }: RequestContext,
    content: Documentation,
): MarkupContent {
    return {
        kind: 'markdown',
        value: services.docRewriter.rewriteMarkdown(
            markdownOf(content),
            services.paths.libUri,
            services.getSettings().quotes,
            services.paths.libUriV2,
        ),
    };
}

/**
 * The type each of `bindings` has as the patch reads it: its written type, or
 * else its value's. tsc gives a name with no written type no type of its own.
 */
export async function bindingTypes(
    { services, signal }: RequestContext,
    doc: OpenDocumentState,
    bindings: readonly AnalyzedBinding[],
): Promise<Map<AnalyzedBinding, string>> {
    const types = new Map<AnalyzedBinding, string>();
    for (const binding of bindings) {
        const { typeSpan } = binding;
        if (typeSpan) {
            types.set(binding, doc.text.slice(typeSpan.start, typeSpan.end));
        }
    }
    const inferred = bindings.filter(({ typeSpan }) => !typeSpan);
    if (inferred.length === 0) {
        return types;
    }
    const found = await services.checker.withChecker(
        doc,
        { signal, timeoutMs: HINT_TIMEOUT_MS },
        (context) =>
            Promise.all(
                inferred.map(async ({ nameEnd }) => {
                    const node = bindingAssignment(context, nameEnd);
                    const { checker } = context;
                    return node
                        ? checker.typeToString(
                              await checker.getTypeAtLocation(node),
                              node,
                          )
                        : null;
                }),
            ),
    );
    inferred.forEach((binding, i) => {
        const type = found[i];
        if (type !== null) {
            types.set(binding, type);
        }
    });
    return types;
}

/** Hover on a `:=` name, where it is made or read: the name and its type. */
async function bindingHover(
    ctx: RequestContext,
    doc: OpenDocumentState,
    { binding, name }: { binding: AnalyzedBinding; name: SourceSpan },
): Promise<Hover | null> {
    const type = (await bindingTypes(ctx, doc, [binding])).get(binding);
    return type === undefined
        ? null
        : {
              contents: {
                  kind: 'markdown',
                  value: `\`\`\`typescript\n${binding.name}: ${type}\n\`\`\``,
              },
              range: rangeFromOffsets(doc.lines, name),
          };
}

export async function handleHover(
    ctx: RequestContext,
    params: HoverParams,
): Promise<Hover | null> {
    const at = openDocumentAt(ctx, params);
    if (!at) {
        return null;
    }
    const { doc, offset } = at;
    const named = bindingNameAt(
        doc.parsed.program,
        doc.validation.bindings,
        offset,
    );
    if (named) {
        return bindingHover(ctx, doc, named);
    }
    const feature = SpanMapFeature.Hover;
    const hover = await askTscAt<Hover>(
        ctx,
        doc,
        'hover',
        params.position,
        feature,
    );
    if (!hover) {
        return null;
    }
    const range = hover.range ? toPatchRange(doc, hover.range, feature) : null;
    const contents = rewrittenDocs(ctx, hover.contents);
    return {
        contents: {
            ...contents,
            value: withoutGeneratedNames(contents.value, doc),
        },
        range: range ?? undefined,
    };
}

/** The innermost `:=` binding with the text at `offset` in its value. */
function bindingAround(
    { validation }: OpenDocumentState,
    offset: number,
): AnalyzedBinding | null {
    return validation.bindings.reduce<AnalyzedBinding | null>(
        (inner, binding) =>
            binding.node.operatorEnd <= offset &&
            offset <= binding.node.end &&
            (!inner || inner.node.start < binding.node.start)
                ? binding
                : inner,
        null,
    );
}

/**
 * Signature help for the call the patch has around `position`. Calls that only
 * the lowered code has are passed over: a `:=` value is in the call around it.
 */
export async function handleSignatureHelp(
    ctx: RequestContext,
    params: SignatureHelpParams,
): Promise<SignatureHelp | null> {
    const at = openDocumentAt(ctx, params);
    if (!at) {
        return null;
    }
    const { doc } = at;
    const named = doc.validation.bindings.find(
        ({ nameStart, node }) =>
            nameStart <= at.offset && at.offset <= node.operatorEnd,
    );
    // tsc has a `:=` name, its type and the operator outside the call.
    let offset = named?.nameStart ?? at.offset;
    while (true) {
        const position: Position = doc.lines.positionAt(offset);
        const help = await askTscAt<SignatureHelp>(
            ctx,
            doc,
            'signatureHelp',
            position,
            SpanMapFeature.SignatureHelp,
            { context: params.context },
        );
        const active = help?.signatures[help.activeSignature ?? 0];
        if (!help || !active) {
            return null;
        }
        const isInternalCall =
            ctx.services.docRewriter.isInternalName(active.label) &&
            !active.label.startsWith(SL_VALUE_PREFIX);
        if (!isInternalCall) {
            for (const sig of help.signatures) {
                sig.label = withoutGeneratedNames(sig.label, doc);
                if (sig.documentation) {
                    sig.documentation = rewrittenDocs(ctx, sig.documentation);
                }
                for (const param of sig.parameters ?? []) {
                    if (typeof param.label === 'string') {
                        param.label = withoutGeneratedNames(param.label, doc);
                    }
                    if (param.documentation) {
                        param.documentation = rewrittenDocs(
                            ctx,
                            param.documentation,
                        );
                    }
                }
            }
            return help;
        }
        const binding = bindingAround(doc, offset);
        if (!binding) {
            return null;
        }
        offset = binding.nameStart;
    }
}
