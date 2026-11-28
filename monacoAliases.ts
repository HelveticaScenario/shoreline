import type { Alias } from 'vite';

/**
 * Deep `monaco-editor` imports, resolved inside the VS Code API's build of the
 * editor (the package `monaco-editor` names). Its internals sit at the same
 * `vs/` paths, and the editor worker is the one export the package keeps.
 */
export const monacoAliases: Alias[] = [
    {
        find: /^monaco-editor\/esm\/(?!vs\/editor\/editor\.worker)(vs\/.*)\.js$/,
        replacement: '@codingame/monaco-vscode-api/vscode/$1',
    },
];
