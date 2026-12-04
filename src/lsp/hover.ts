import type {
    Hover,
    HoverParams,
    MarkupContent,
    Position,
    SignatureHelp,
    SignatureHelpParams,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import type { AnalyzedBinding } from '@shoreline/lang';
import { HINT_TIMEOUT_MS } from './checker';
import { toPatchRange, type OpenDocumentState } from './documentStore';
import { rangeFromOffsets } from './lspHelpers';
import type { RequestContext } from './serverServices';
import {
    askTscAt,
    bindingAssignment,
    bindingAt,
    openDocumentAt,
} from './tscQuery';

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
        ),
    };
}

/**
 * Hover on a `:=` name with no written type. tsc gives such a name no type
 * where it is written, so this shows its value's.
 */
async function bindingHover(
    { services, signal }: RequestContext,
    doc: OpenDocumentState,
    { name, nameEnd, nameStart }: AnalyzedBinding,
): Promise<Hover | null> {
    const type = await services.checker.withChecker(
        doc,
        { signal, timeoutMs: HINT_TIMEOUT_MS },
        async (context) => {
            const { checker } = context;
            const node = bindingAssignment(context, nameEnd);
            return node
                ? checker.typeToString(
                      await checker.getTypeAtLocation(node),
                      node,
                  )
                : null;
        },
    );
    return type === null
        ? null
        : {
              contents: {
                  kind: 'markdown',
                  value: `\`\`\`typescript\nlet ${name}: ${type}\n\`\`\``,
              },
              range: rangeFromOffsets(doc.lines, {
                  end: nameEnd,
                  start: nameStart,
              }),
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
    const binding = bindingAt(doc, offset);
    if (binding?.typeSpan === null) {
        return bindingHover(ctx, doc, binding);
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
    return {
        contents: rewrittenDocs(ctx, hover.contents),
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
    for (;;) {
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
        if (!ctx.services.docRewriter.isInternalName(active.label)) {
            for (const part of help.signatures.flatMap((s) => [
                s,
                ...(s.parameters ?? []),
            ])) {
                if (part.documentation) {
                    part.documentation = rewrittenDocs(ctx, part.documentation);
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
