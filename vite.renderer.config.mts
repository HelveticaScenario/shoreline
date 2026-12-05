import path from 'node:path';
import mdx from '@mdx-js/rollup';
import react from '@vitejs/plugin-react';
import remarkGfm from 'remark-gfm';
import { defineConfig } from 'vite';

// https://vitejs.dev/config
export default defineConfig({
    resolve: {
        alias: {
            '@shoreline/lang': path.resolve(
                import.meta.dirname,
                'src/lang/index.ts',
            ),
        },
    },
    build: {
        sourcemap: true,
    },
    worker: { format: 'es' },
    // Workers load only once an editor opens, too late for the dev server's
    // startup scan; a dependency it finds then reloads the whole page.
    optimizeDeps: {
        include: [
            'monaco-editor/esm/vs/editor/editor.worker.js',
            '@codingame/monaco-vscode-standalone-json-language-features/worker',
        ],
    },
    plugins: [
        // MDX compiles to JSX first, so plugin-react's transform sees it.
        { enforce: 'pre', ...mdx({ remarkPlugins: [remarkGfm] }) },
        react({
            babel: {
                // By name: plugin-react recognises the compiler only by this
                // string, and turns off `retainLines` for it.
                plugins: ['babel-plugin-react-compiler'],
            },
            include: /\.(mdx|js|jsx|ts|tsx)$/,
        }),
    ],
});
