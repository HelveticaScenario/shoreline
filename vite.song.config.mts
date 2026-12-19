import { defineConfig } from 'vite';

export default defineConfig({
    build: {
        lib: {
            entry: 'src/song/entry.ts',
            fileName: () => 'shoreline-song.mjs',
            formats: ['es'],
        },
        sourcemap: true,
    },
});
