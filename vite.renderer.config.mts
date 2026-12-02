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
            '@shoreline/prettier-plugin': path.resolve(
                import.meta.dirname,
                'src/lang/prettierPlugin.ts',
            ),
        },
    },
    build: {
        sourcemap: true,
    },
    worker: { format: 'es' },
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
