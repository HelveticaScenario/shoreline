import type { ModuleSchema } from '@modular/core';
import {
    CompletionItemKind,
    type CompletionItem,
} from 'vscode-languageserver-protocol';
import {
    aroundValue,
    codeStyleFromPrettier,
    moduleNames,
    propertyName,
    quoteFreely,
    schemasByName,
    typedValueAt,
    type ScopeIndex,
    type ShorelineNode,
    type StringAtCursor,
} from '@shoreline/lang';
import type { JSONSchema } from '../shared/dsl/jsonSchema';
import type { OpenDocumentState } from './documentStore';
import { rangeFromOffsets } from './lspHelpers';
import type { ServerServices } from './serverServices';
import { stringItem } from './stringCompletions';

/** What an item for input `index` shows. Inputs keep the system's order. */
function deviceItem(index: number): Omit<CompletionItem, 'label'> {
    return {
        detail: `MIDI input #${index}`,
        kind: CompletionItemKind.Value,
        sortText: String(index).padStart(3, '0'),
    };
}

/** Whether `property`, in `ancestors`, is the device a module listens to. */
function isMidiDevice(
    property: ShorelineNode | undefined,
    ancestors: readonly ShorelineNode[],
    schemas: readonly ModuleSchema[],
    scopes: ScopeIndex,
): boolean {
    const object = ancestors.at(-1);
    const call = aroundValue(ancestors.slice(0, -1)).at(-1);
    if (
        !property ||
        propertyName(property) !== 'device' ||
        object?.type !== 'ObjectExpression' ||
        call?.type !== 'CallExpression'
    ) {
        return false;
    }
    const { direct } = moduleNames(call.callee, scopes);
    const params: JSONSchema | undefined = schemasByName(schemas).get(
        direct ?? '',
    )?.paramsSchema;
    return params?.properties?.device !== undefined;
}

/** The MIDI inputs, if `string` names the one a module listens to. */
export function midiStringCompletions(
    services: ServerServices,
    doc: OpenDocumentState,
    string: StringAtCursor,
): CompletionItem[] | null {
    const { ancestors } = string;
    return isMidiDevice(
        ancestors.at(-1),
        ancestors.slice(0, -1),
        services.getSchemas(),
        doc.scopes,
    )
        ? services
              .getMidiInputs()
              .map((name, index) =>
                  stringItem(doc, string, name, deviceItem(index)),
              )
        : null;
}

/** The MIDI inputs in quotes, if `offset` is where a device goes. */
export function midiValueCompletions(
    services: ServerServices,
    doc: OpenDocumentState,
    offset: number,
): CompletionItem[] | null {
    const typed = typedValueAt(doc.parsed, offset);
    if (
        !typed ||
        !isMidiDevice(
            typed.property,
            typed.ancestors,
            services.getSchemas(),
            doc.scopes,
        )
    ) {
        return null;
    }
    const { end, start } = typed.span;
    const quote = codeStyleFromPrettier(services.getSettings()).quote;
    return services.getMidiInputs().map((name, index) => ({
        ...deviceItem(index),
        label: name,
        textEdit: {
            newText: quoteFreely(name, quote),
            range: rangeFromOffsets(doc.lines, { end, start }),
        },
    }));
}
