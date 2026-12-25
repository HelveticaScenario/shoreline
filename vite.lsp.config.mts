import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
    build: {
        // An ES module keeps `import.meta.url`, which bundled dependencies
        // read while they load.
        lib: {
            entry: 'src/lsp/entry.ts',
            fileName: () => 'shoreline-lsp.mjs',
            formats: ['es'],
        },
        rollupOptions: {
            external: ['@modular/core'],
            output: {
                // Bundled CommonJS dependencies load Node builtins with `require`.
                banner: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
            },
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
