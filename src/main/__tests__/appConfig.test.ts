import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type AppConfig, createConfigStore, parseConfig } from '../appConfig';

// No test waits on the OS: each one delivers the watch events itself.
vi.mock('fs', async (importOriginal) => {
    const { EventEmitter } = await import('events');
    return {
        ...(await importOriginal<typeof import('fs')>()),
        watch: vi.fn(() =>
            Object.assign(new EventEmitter(), { close: () => {} }),
        ),
    };
});

describe('parseConfig', () => {
    test('keeps valid fields when one field is invalid', () => {
        const config = parseConfig({
            fontSize: 7, // below the schema minimum of 8
            lastOpenedFolder: '/Users/me/patches',
            theme: 'modular-dark',
        });
        expect(config).toEqual({
            lastOpenedFolder: '/Users/me/patches',
            theme: 'modular-dark',
        });
    });

    test('passes unknown fields through untouched', () => {
        const config = parseConfig({
            futureSetting: { nested: true },
            theme: 'modular-dark',
        });
        expect(config).toEqual({
            futureSetting: { nested: true },
            theme: 'modular-dark',
        });
    });

    test('an invalid nested field drops only that field, keeping siblings', () => {
        const config = parseConfig({
            audioConfig: {
                hostId: 'coreaudio',
                outputDeviceId: 'X',
                sampleRate: '48000', // string, schema wants a number
            },
        });
        expect(config).toEqual({
            audioConfig: { hostId: 'coreaudio', outputDeviceId: 'X' },
        });
    });

    test('unknown nested keys inside known fields pass through untouched', () => {
        const config = parseConfig({
            audioConfig: { exclusiveMode: true, hostId: 'coreaudio' },
        });
        expect(config).toEqual({
            audioConfig: { exclusiveMode: true, hostId: 'coreaudio' },
        });
    });

    test('returns null for a non-object root', () => {
        expect(parseConfig(null)).toBeNull();
        expect(parseConfig([1, 2])).toBeNull();
        expect(parseConfig('theme')).toBeNull();
    });

    test('validates recordingDirectory as an optional string', () => {
        expect(
            parseConfig({ recordingDirectory: '/Users/me/Recordings' }),
        ).toEqual({
            recordingDirectory: '/Users/me/Recordings',
        });
        expect(parseConfig({ recordingDirectory: 42 })).toEqual({});
    });
});

describe('createConfigStore', () => {
    let dir: string;
    let configFile: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appconfig-test-'));
        configFile = path.join(dir, 'config.json');
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(dir, { force: true, recursive: true });
    });

    test('one invalid field survives a load-merge-save cycle without losing the rest', () => {
        fs.writeFileSync(
            configFile,
            JSON.stringify({
                fontSize: 7,
                lastOpenedFolder: '/Users/me/patches',
                skippedUpdateVersion: '1.2.3',
                theme: 'modular-dark',
            }),
        );
        const store = createConfigStore(configFile);

        store.update((config) => {
            config.audioConfig = { hostId: 'coreaudio', sampleRate: 48000 };
        });

        const onDisk = JSON.parse(fs.readFileSync(configFile, 'utf-8'));
        expect(onDisk).toEqual({
            audioConfig: { hostId: 'coreaudio', sampleRate: 48000 },
            lastOpenedFolder: '/Users/me/patches',
            skippedUpdateVersion: '1.2.3',
            theme: 'modular-dark',
        });
    });

    test('a fresh install quotes strings in backticks; an existing config keeps its own quotes', () => {
        const store = createConfigStore(configFile);
        store.ensureExists();
        expect(store.load().prettier).toEqual({ quotes: 'backtick' });

        fs.writeFileSync(configFile, JSON.stringify({ theme: 'modular-dark' }));
        store.ensureExists();
        expect(store.load().prettier).toBeUndefined();
    });

    test('update never rewrites an unparseable config file', () => {
        fs.writeFileSync(configFile, '{ not json');
        const store = createConfigStore(configFile);

        expect(store.load()).toEqual({});
        store.update((config) => {
            config.theme = 'modular-dark';
        });

        expect(fs.readFileSync(configFile, 'utf-8')).toBe('{ not json');
    });

    test('update on a missing file creates it', () => {
        const store = createConfigStore(configFile);
        store.update((config) => {
            config.theme = 'modular-dark';
        });
        expect(JSON.parse(fs.readFileSync(configFile, 'utf-8'))).toEqual({
            theme: 'modular-dark',
        });
    });

    // The folder is watched rather than the file: an atomic save
    // (write-temp-then-rename) replaces the file's inode, which detaches a
    // watch on the file itself.
    test('watcher reports each save of the config file, atomic saves included', () => {
        const store = createConfigStore(configFile);
        store.save({ fontSize: 12 });
        const seen: AppConfig[] = [];
        const watcher = store.watch((config) => {
            seen.push(config);
        });
        const [watched, listener] = vi.mocked(fs.watch).mock
            .lastCall as unknown as [
            string,
            (event: string, filename: string | null) => void,
        ];
        const atomicSave = (config: AppConfig) => {
            const tmp = path.join(dir, 'config.json.tmp');
            fs.writeFileSync(tmp, JSON.stringify(config));
            listener('change', 'config.json.tmp');
            fs.renameSync(tmp, configFile);
            listener('rename', 'config.json');
        };
        try {
            expect(watched).toBe(dir);

            atomicSave({ fontSize: 14 });
            atomicSave({ fontSize: 16 });
            expect(seen).toEqual([{ fontSize: 14 }, { fontSize: 16 }]);

            // Some platforms report no filename at all.
            store.save({ fontSize: 18 });
            listener('change', null);
            expect(seen.at(-1)).toEqual({ fontSize: 18 });

            fs.writeFileSync(configFile, '{ "fontSize": 2');
            listener('change', 'config.json');
            expect(seen).toHaveLength(3);
        } finally {
            watcher.close();
        }
    });
});
