import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
    build: {
        rollupOptions: {
            external: ['@modular/core'],
        },
        sourcemap: true,
    },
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
});
