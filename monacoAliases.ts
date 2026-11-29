import path from 'path';
import type { Alias } from 'vite';

const typescriptFeatures =
    '@codingame/monaco-vscode-standalone-typescript-language-features';

/**
 * The TypeScript language features package exports only its entry and its
 * worker; the renderer's TypeScript worker and JSDoc link providers import
 * its other files, which this resolves by path.
 */
export const monacoAliases: Alias[] = [
    {
        find: new RegExp(`^${typescriptFeatures}/(?!worker$)(.+)$`),
        replacement: `${path.resolve(__dirname, 'node_modules', typescriptFeatures)}/$1`,
    },
];
