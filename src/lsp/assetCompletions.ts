import type { ModuleSchema } from '@modular/core';
import {
    calledModule,
    type ScopeIndex,
    type StringAtCursor,
} from '@shoreline/lang';
import {
    CompletionItemKind,
    type CompletionItem,
} from 'vscode-languageserver-protocol';
import type { AssetKind } from '../shared/assetFiles';
import {
    BUILTIN_DRAWINGS,
    BUILTIN_PREFIX,
    BUILTIN_WAV_PATHS,
} from '../shared/builtinAssets';
import { BUILTIN_DX7_VOICES } from '../shared/builtinDx7';
import { voiceFragments } from '../shared/dx7Voice';
import type { OpenDocumentState } from './documentStore';
import type { WorkspaceAssetEntry } from './protocol';
import type { ServerServices } from './serverServices';
import { own } from './signalSites/calls';
import { signalSiteTablesOf } from './siteTables';
import { stringItem } from './stringCompletions';

const ASSET_DETAILS: Record<AssetKind, string> = {
    drawing: 'SVG drawing',
    image: 'Image',
    syx: 'DX7 voices',
    video: 'Video',
    wav: 'Audio file',
};

/** A path to offer, and the words shown beside it. */
interface PathSuggestion {
    path: string;
    kind: AssetKind;
    detail: string;
}

/** Every voice of a `.syx` file: the file alone when it holds only one. */
function voiceSuggestions(
    path: string,
    names: readonly string[],
): PathSuggestion[] {
    const voice = (value: string, detail: string): PathSuggestion => ({
        detail,
        kind: 'syx',
        path: value,
    });
    return names.length === 1
        ? [voice(path, `DX7 voice ${names[0]}`)]
        : [
              voice(path, `${ASSET_DETAILS.syx}: the first, ${names[0]}`),
              ...voiceFragments(names).map((fragment, i) =>
                  voice(
                      `${path}#${fragment}`,
                      `DX7 voice ${i + 1} of ${names.length}: ${names[i]}`,
                  ),
              ),
          ];
}

function workspaceSuggestions(
    assets: readonly WorkspaceAssetEntry[],
): PathSuggestion[] {
    return assets.flatMap(({ kind, path, voices }) =>
        kind === 'syx' && voices && voices.length > 0
            ? voiceSuggestions(path, voices)
            : [{ detail: ASSET_DETAILS[kind], kind, path }],
    );
}

const BUILTIN_SUGGESTIONS: readonly PathSuggestion[] = [
    ...BUILTIN_WAV_PATHS.map((path) => ({
        detail: ASSET_DETAILS.wav,
        kind: 'wav' as const,
        path,
    })),
    ...BUILTIN_DRAWINGS.map(({ path }) => ({
        detail: ASSET_DETAILS.drawing,
        kind: 'drawing' as const,
        path,
    })),
    ...BUILTIN_DX7_VOICES.flatMap(({ name, path }) =>
        voiceSuggestions(path, [name]),
    ),
];

/**
 * The kind of file `string` names, when it is an argument of a call that takes
 * one, or an entry of a list that is an argument of a call that takes a list. A module's chain form reads the value before it as argument 0.
 */
function expectedKind(
    { ancestors, value }: StringAtCursor,
    schemas: readonly ModuleSchema[],
    scopes: ScopeIndex,
): AssetKind | undefined {
    const parent = ancestors.at(-1);
    const list = parent?.type === 'ArrayExpression' ? parent : null;
    const call = list ? ancestors.at(-2) : parent;
    if (call?.type !== 'CallExpression') {
        return undefined;
    }
    const index = (call.arguments as unknown[]).indexOf(list ?? value);
    if (index === -1) {
        return undefined;
    }
    const { assets, modules } = signalSiteTablesOf(schemas);
    const called = calledModule(call.callee, scopes, (name, receiver) =>
        receiver && !modules[name]?.chainable ? null : own(assets, name),
    );
    const wanted = called?.module[index + (called.receiver ? 1 : 0)];
    if (typeof wanted === 'object') {
        return list ? wanted.listOf : undefined;
    }
    return list ? undefined : wanted;
}

/**
 * The paths that can go in `string`: the workspace's, and the voices of its
 * `.syx` files, after `/`, and bundled files after `builtin/` or part of it.
 * `only` is whether the call takes nothing else there.
 */
export function assetCompletions(
    services: ServerServices,
    doc: OpenDocumentState,
    string: StringAtCursor,
): { items: CompletionItem[]; only: boolean } | null {
    const { typed } = string;
    const suggestions = typed.startsWith('/')
        ? workspaceSuggestions(services.getAssets())
        : typed !== '' &&
            (BUILTIN_PREFIX.startsWith(typed) ||
                typed.startsWith(BUILTIN_PREFIX))
          ? BUILTIN_SUGGESTIONS
          : null;
    if (!suggestions) {
        return null;
    }
    const wanted = expectedKind(string, services.getSchemas(), doc.scopes);
    return {
        items: suggestions
            .filter(({ kind }) => !wanted || kind === wanted)
            .map(({ detail, path }) =>
                stringItem(doc, string, path, {
                    detail,
                    kind: CompletionItemKind.File,
                }),
            ),
        only: wanted !== undefined,
    };
}
