/**
 * Links in docs the language server shows: a DSL type, module or global opens
 * in the Docs panel, any other declaration in a peek.
 */
import type { IDisposable, IPosition, Uri } from 'monaco-editor';
import { ICommandService } from '@codingame/monaco-vscode-api/vscode/vs/platform/commands/common/commands.service';
import type { ModuleSchema } from '@modular/core';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { type DocsTarget, SHOW_DOCS_COMMAND } from '../docsCommand';
import { executeCommand } from '../../keybindings/commands';
import { type DocsNames, docsTargetForName } from './definitionDocs';

/** A link in docs: the name it shows and the declaration it names, if known. */
export interface DocLinkRef {
    name: string;
    target?: { fileName: string; textSpan: { start: number; length: number } };
}

/** Returns the URI a link opens, or undefined to render it as plain code. */
export type DocLinkResolver = (ref: DocLinkRef) => string | undefined;

export const OPEN_LINK_COMMAND = 'shoreline.openJsDocLink';

/** `isTrusted` scoped to the link command, so doc text cannot run others. */
export const LINK_TRUST = { enabledCommands: [OPEN_LINK_COMMAND] };

type LinkAction =
    | ({ kind: 'docs' } & DocsTarget)
    | {
          kind: 'peek';
          from: string;
          position: IPosition;
          file: string;
          start: number;
          length: number;
      };

/**
 * Resolves links shown at `position` in `model`: DSL types, modules and
 * globals open in the Docs panel, any other declaration opens in a peek at
 * `position`.
 */
export function linkResolver(
    names: DocsNames,
    from: Uri,
    position: IPosition,
): DocLinkResolver {
    return ({ name, target }: DocLinkRef) => {
        const docs = docsTargetForName(name, names);
        let action: LinkAction | undefined;
        if (docs) {
            action = { kind: 'docs', ...docs };
        } else if (target) {
            action = {
                file: target.fileName,
                from: from.toString(),
                kind: 'peek',
                length: target.textSpan.length,
                position: {
                    column: position.column,
                    lineNumber: position.lineNumber,
                },
                start: target.textSpan.start,
            };
        }
        return (
            action &&
            `command:${OPEN_LINK_COMMAND}?${encodeURIComponent(JSON.stringify([action]))}`
        );
    };
}

function openLink(
    monaco: Monaco,
    commands: ICommandService,
    action: LinkAction,
) {
    if (action.kind === 'docs') {
        const { name, symbolType } = action;
        executeCommand(SHOW_DOCS_COMMAND, { name, symbolType });
        return;
    }
    const target = monaco.editor.getModel(monaco.Uri.parse(action.file));
    if (!target) {
        return;
    }
    const range = monaco.Range.fromPositions(
        target.getPositionAt(action.start),
        target.getPositionAt(action.start + action.length),
    );
    void commands.executeCommand(
        'editor.action.peekLocations',
        monaco.Uri.parse(action.from),
        new monaco.Position(action.position.lineNumber, action.position.column),
        [{ range, uri: target.uri }],
        'peek',
    );
}

/** Opens what a docs link names: the Docs panel, or a peek at the lib. */
export function registerOpenLinkCommand(monaco: Monaco): IDisposable {
    return monaco.editor.registerCommand(
        OPEN_LINK_COMMAND,
        (accessor, action: LinkAction) =>
            openLink(monaco, accessor.get(ICommandService), action),
    );
}

/**
 * Completion labels an experimental module can appear under: its factory
 * name and its chain-method name.
 */
export function experimentalLabels(
    schemas: readonly ModuleSchema[],
): ReadonlySet<string> {
    return new Set(
        schemas
            .filter((s) => s.experimental)
            .flatMap((s) => {
                const leaf = s.name.split('.').pop() ?? s.name;
                return [leaf, leaf.replace(/^\$/, '')];
            }),
    );
}
