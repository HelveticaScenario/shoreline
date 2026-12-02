import path from 'node:path';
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
        rollupOptions: {
            external: ['@modular/core'],
        },
    },
});
