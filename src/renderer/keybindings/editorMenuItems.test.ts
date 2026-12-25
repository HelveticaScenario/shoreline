/**
 * The command registry and the context keys are shared by every test, so each
 * test cleans up after itself. The editor is a stand-in with only `getAction`.
 */
import { afterEach, describe, expect, test } from 'vitest';
import type { editor } from 'monaco-editor';

import {
    buildEditorMenuItems,
    buildReadOnlyEditorMenuItems,
} from './editorMenuItems';
import { registerCommand, unregisterCommand } from './commands';
import { contextKeys } from './contextKey';

const TEST_IDS = ['test.ctx.update', 'test.ctx.palette', 'test.ctx.when'];

afterEach(() => {
    for (const id of TEST_IDS) {
        unregisterCommand(id);
    }
    contextKeys.reset();
});

/**
 * An editor whose every action is supported and labelled with its id, except
 * as `overrides` says; `null` is an action the editor does not expose.
 */
function fakeEditor(
    overrides: Record<
        string,
        { label?: string; supported?: boolean } | null
    > = {},
): editor.ICodeEditor {
    return {
        getAction: (id: string) => {
            if (overrides[id] === null) {
                return null;
            }
            const o = overrides[id] ?? {};
            return {
                id,
                isSupported: () => o.supported ?? true,
                label: o.label ?? id,
                run: () => Promise.resolve(),
            };
        },
    } as unknown as editor.ICodeEditor;
}

type Menu = ReturnType<typeof buildEditorMenuItems>;
type Row = string | [string, boolean] | [string, Row[]];

/**
 * A menu as rows: a command as its id and whether it is enabled, a submenu as
 * its label and rows, a clipboard role by name, and `---` between groups.
 */
function rows(items: Menu): Row[] {
    return items.map((item): Row => {
        if (item === null) {
            return '---';
        }
        switch (item.kind) {
            case 'command':
                return [item.commandId, item.enabled];
            case 'submenu':
                return [item.label, rows(item.items)];
            case 'role':
                return item.role;
        }
    });
}

describe('the editor menu', () => {
    test('holds navigation, a Peek submenu, editing and the clipboard, in groups', () => {
        expect(rows(buildEditorMenuItems(fakeEditor()))).toEqual([
            ['editor.action.revealDefinition', true],
            ['editor.action.goToReferences', true],
            ['editor.action.quickOutline', true],
            [
                'Peek',
                [
                    ['editor.action.peekDefinition', true],
                    ['editor.action.referenceSearch.trigger', true],
                ],
            ],
            '---',
            ['editor.action.rename', true],
            ['editor.action.changeAll', true],
            ['editor.action.formatDocument', true],
            ['editor.action.formatSelection', true],
            '---',
            'cut',
            'copy',
            'paste',
        ]);
    });

    test('takes the label and enabled state of an action from the editor', () => {
        const items = buildEditorMenuItems(
            fakeEditor({
                'editor.action.rename': {
                    label: 'Rename Symbol ',
                    supported: false,
                },
            }),
        );
        expect(items[5]).toEqual({
            commandId: 'editor.action.rename',
            enabled: false,
            kind: 'command',
            label: 'Rename Symbol',
        });
    });

    test('enables an action the editor does not expose by its provider', () => {
        const stub = fakeEditor({ 'editor.action.quickOutline': null });
        contextKeys.set('editorHasDocumentSymbolProvider', false);
        const items = buildEditorMenuItems(stub);
        expect(items[2]).toEqual({
            commandId: 'editor.action.quickOutline',
            enabled: false,
            kind: 'command',
            label: 'Go to Symbol...',
        });
        contextKeys.set('editorHasDocumentSymbolProvider', true);
        expect(rows(buildEditorMenuItems(stub))[2]).toEqual([
            'editor.action.quickOutline',
            true,
        ]);
    });

    test('puts patch commands first and the palette last, each in a group', () => {
        registerCommand('test.ctx.update', () => {}, {
            contextMenu: { group: '1_patch', order: 1 },
            label: 'Update Patch',
        });
        registerCommand('test.ctx.palette', () => {}, {
            contextMenu: { group: 'z_commands', order: 1 },
            label: 'Command Palette',
        });
        const menu = rows(buildEditorMenuItems(fakeEditor()));
        expect(menu.slice(0, 2)).toEqual([['test.ctx.update', true], '---']);
        expect(menu.slice(-2)).toEqual(['---', ['test.ctx.palette', true]]);
    });

    test('leaves out a command whose when-clause is false', () => {
        registerCommand('test.ctx.when', () => {}, {
            contextMenu: { group: '1_patch', order: 1 },
            label: 'Focused Only',
            when: 'editorFocused',
        });
        const first = () => rows(buildEditorMenuItems(fakeEditor()))[0];
        contextKeys.set('editorFocused', false);
        expect(first()).toEqual(['editor.action.revealDefinition', true]);
        contextKeys.set('editorFocused', true);
        expect(first()).toEqual(['test.ctx.when', true]);
    });
});

describe('the menu of a docs example', () => {
    test('offers definitions and Copy, and nothing that edits', () => {
        registerCommand('test.ctx.update', () => {}, {
            contextMenu: { group: '1_patch', order: 1 },
            label: 'Update Patch',
        });
        expect(rows(buildReadOnlyEditorMenuItems(fakeEditor()))).toEqual([
            ['editor.action.revealDefinition', true],
            ['editor.action.peekDefinition', true],
            '---',
            'copy',
        ]);
    });

    test('enables definitions whatever language the patch editor holds', () => {
        contextKeys.set('editorHasDefinitionProvider', false);
        const items = buildReadOnlyEditorMenuItems(
            fakeEditor({
                'editor.action.peekDefinition': null,
                'editor.action.revealDefinition': null,
            }),
        );
        expect(rows(items)).toEqual([
            ['editor.action.revealDefinition', true],
            ['editor.action.peekDefinition', true],
            '---',
            'copy',
        ]);
    });
});
