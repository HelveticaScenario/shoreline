import { describe, expect, test, vi } from 'vitest';
import {
    DECLARATIONS,
    RECORDS,
    connect,
    declareWith,
    latest,
    server,
    setUpSupervisor,
    statuses,
    supervisor,
} from './supervisorHarness';

setUpSupervisor();

describe('state', () => {
    test('every server gets all of it once it is ready', () => {
        supervisor.updateSettings({ printWidth: 44 });
        supervisor.updateMidiInputs(['KeyStep']);
        supervisor.updateAssets([{ kind: 'wav', path: '/a.wav' }]);
        supervisor.updateRunRecords(RECORDS);
        connect('a');
        expect(latest().of('declarationsUpdated')).toEqual([]);

        latest().ready();
        const state = () =>
            latest().posted.filter(
                ({ type }) => type !== 'portHandoff' && type !== 'ping',
            );
        const first = state();
        expect(first).toEqual([
            {
                settings: expect.objectContaining({
                    printWidth: 44,
                    singleQuote: true,
                    tabWidth: 2,
                }),
                type: 'settingsUpdated',
            },
            { inputs: ['KeyStep'], type: 'midiInputsChanged' },
            {
                assets: [{ kind: 'wav', path: '/a.wav' }],
                type: 'assetsChanged',
            },
            { records: RECORDS, type: 'runResultsUpdated' },
            { ...DECLARATIONS, type: 'declarationsUpdated' },
        ]);

        latest().crash();
        vi.advanceTimersByTime(100);
        expect(state()).toEqual([]);
        latest().ready();
        expect(state()).toEqual(first);
    });

    test('a restart replays the newest records of each patch', () => {
        const other = { ...RECORDS, uri: 'file:///b.sl' };
        const newer = { ...RECORDS, version: 4 };
        connect('a');
        latest().ready();
        supervisor.updateRunRecords(RECORDS);
        supervisor.updateRunRecords(other);
        supervisor.updateRunRecords(newer);
        latest().crash();
        vi.advanceTimersByTime(100);
        latest().ready();
        expect(
            latest()
                .of('runResultsUpdated')
                .map(({ records }) => records),
        ).toEqual([newer, other]);
    });

    test('a restart replays what song scripts shown can name, and no other', () => {
        const song = (n: number) => ({
            nodeIds: [],
            problems: [],
            scenes: [],
            slots: ['bass'],
            songUri: `file:///ws/${n}.song.ts`,
        });
        connect('a');
        latest().ready();
        supervisor.updateSongContext(song(1));
        supervisor.updateSongContext(song(1));
        supervisor.updateSongContext(song(2));
        supervisor.forgetSongContext(song(2).songUri);
        expect(latest().of('songContextUpdated')).toHaveLength(2);
        latest().crash();
        vi.advanceTimersByTime(100);
        latest().ready();
        expect(
            latest()
                .of('songContextUpdated')
                .map(({ context }) => context),
        ).toEqual([song(1)]);
    });

    test('records from before a window reloads are not replayed', () => {
        connect('a');
        latest().ready();
        supervisor.updateRunRecords(RECORDS);
        connect('reload');
        const other = { ...RECORDS, uri: 'file:///b.sl' };
        supervisor.updateRunRecords(other);
        latest().crash();
        vi.advanceTimersByTime(100);
        latest().ready();
        expect(
            latest()
                .of('runResultsUpdated')
                .map(({ records }) => records),
        ).toEqual([other]);
    });

    test('records of a closed patch are not replayed', () => {
        connect('a');
        latest().ready();
        const other = { ...RECORDS, uri: 'file:///b.sl' };
        supervisor.updateRunRecords(RECORDS);
        supervisor.updateRunRecords(other);
        supervisor.forgetRunRecords(RECORDS.uri);
        latest().crash();
        vi.advanceTimersByTime(100);
        latest().ready();
        expect(
            latest()
                .of('runResultsUpdated')
                .map(({ records }) => records),
        ).toEqual([other]);
    });

    test('settings, MIDI inputs and assets are sent when they change', () => {
        connect('a');
        latest().ready();
        for (const printWidth of [44, 44, 50]) {
            supervisor.updateSettings({ printWidth });
        }
        for (const name of ['/a.wav', '/a.wav', '/b.wav']) {
            supervisor.updateAssets([{ kind: 'wav', path: name }]);
        }
        for (const names of [[], [], ['KeyStep'], ['KeyStep'], []]) {
            supervisor.updateMidiInputs(names);
        }
        expect(latest().of('settingsUpdated')).toHaveLength(2);
        expect(
            latest()
                .of('midiInputsChanged')
                .map(({ inputs }) => inputs),
        ).toEqual([[], ['KeyStep'], []]);
        expect(latest().of('assetsChanged')).toHaveLength(2);
    });

    test('equal records are sent again', () => {
        connect('a');
        latest().ready();
        supervisor.updateRunRecords(RECORDS);
        supervisor.updateRunRecords({ ...RECORDS });
        expect(latest().of('runResultsUpdated')).toHaveLength(2);
    });

    test.each<[string, () => typeof DECLARATIONS]>([
        [
            'cannot be made',
            () => {
                throw new Error('no declarations');
            },
        ],
        ['are empty', () => ({ ...DECLARATIONS, libSource: ' \n' })],
    ])('the last declarations are kept when new ones %s', (_name, make) => {
        connect('a');
        latest().ready();
        declareWith(make);
        latest().crash();
        vi.advanceTimersByTime(100);
        latest().ready();
        expect(latest().of('declarationsUpdated')).toEqual([
            { ...DECLARATIONS, type: 'declarationsUpdated' },
        ]);
        expect(console.warn).toHaveBeenCalledWith(
            expect.stringContaining('keeping the last ones'),
            expect.any(Error),
        );
        expect(statuses.at(-1)).toMatchObject({
            declarations: 'stale',
            server: 'ready',
        });
    });

    test('the warning clears once the declarations are made again', () => {
        connect('a');
        declareWith(() => {
            throw new Error('no declarations');
        });
        latest().ready();
        expect(statuses.at(-1)!.declarations).toBe('missing');
        declareWith(() => DECLARATIONS);
        latest().crash();
        vi.advanceTimersByTime(100);
        latest().ready();
        expect(statuses.at(-1)).toMatchObject({ server: 'ready' });
        expect(statuses.at(-1)!.declarations).toBeUndefined();
    });

    test('a server with no declarations at all still starts', () => {
        declareWith(() => {
            throw new Error('no declarations');
        });
        connect('a');
        latest().start();
        expect(server()).toBe('ready');
        expect(latest().of('declarationsUpdated')).toEqual([]);
        expect(supervisor.status.declarations).toBe('missing');
    });
});

test('each status is reported once', () => {
    connect('a');
    latest().ready();
    latest().typeChecker('starting');
    latest().typeChecker('ready', 4242);
    latest().typeChecker('ready', 4242);
    expect(statuses.map((s) => `${s.server} ${s.typeChecker}`)).toEqual([
        'starting starting',
        'ready starting',
        'ready ready',
    ]);
});
