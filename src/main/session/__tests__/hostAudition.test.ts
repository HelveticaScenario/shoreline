import type { ModuleSchema } from '@modular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type {
    SemanticControlIntent,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import { HostPlaybackController } from '../hostPlayback';
import {
    ControlMessageSchema,
    RpcPlaybackRunParamSchema,
} from '../protocolSchemas';
import { runPlayback } from './playbackRun';
import { makeBridge } from './sessionPeerDocs';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];

const START_MS = 1_000_000;
/** Bar 0 at 120 BPM in 4/4, the start lead after the first run. */
const ORIGIN_MS = START_MS + 220;
const BAR_MS = 2_000;
const atBarMs = (bar: number) => ORIGIN_MS + bar * BAR_MS;

const BUFFER = "bass: $saw('c2')\nlead: $sine('e4')";
const INTRO = "bass: $saw('g1')\npad: $tri('c3')";
const NODES = { broken: "bass: $saw(\npad: $tri('c3')", intro: INTRO };
const BASS_FREQ = 'track:bass::saw.freq';
const LEAD_FREQ = 'track:lead::sine.freq';
const INTRO_PLAY = { kind: 'node', label: 'intro', nodeId: 'intro' } as const;

let sim: SessionSim | null = null;

afterEach(() => {
    sim?.dispose();
    sim = null;
    vi.useRealTimers();
});

function edit(peer: string, search: string, replacement: string): void {
    const text = sim!.docText();
    const at = text.indexOf(search);
    expect(at, `"${search}" in ${text}`).toBeGreaterThanOrEqual(0);
    sim!.editAt(peer, at, search.length, replacement);
}

/** Playing the buffer since bar 0, now in bar 2. */
async function playing(): Promise<SessionSim> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START_MS);
    sim = createSessionSim({
        guestPeerIds: ['ana', 'bo'],
        historyNodes: NODES,
        hostPeerId: 'host',
        initialSource: BUFFER,
        peerNames: { ana: 'Ana', bo: 'Bo', host: 'Hal' },
        schemas,
    });
    await sim.run('host');
    vi.setSystemTime(atBarMs(2.1));
    return sim;
}

/** What a peer joining now applies last. */
function lastJoined(s: SessionSim): SessionPlaybackCommand | null {
    const { lastPlayback, pendingPlayback } = s.joinState();
    return pendingPlayback.at(-1) ?? lastPlayback;
}

describe('an audition in a session', () => {
    it("plays a guest's node for every peer at one bar, credited to the guest", async () => {
        const s = await playing();
        const baseline = s.returnSource();
        const command = await s.run('ana', 'NextBar', INTRO_PLAY);
        expect(command).toMatchObject({
            atBar: 3,
            audition: { by: 'Ana', label: 'intro', nodeId: 'intro' },
            kind: 'run',
            senderId: 'ana',
            source: INTRO,
        });
        expect(s.broadcasts.at(-1)).toEqual(command);
        expect(s.returnSource()).toBe(baseline);
        expect(s.docText()).toBe(BUFFER);
    });

    it('crosses the wire with its mark, as its request crosses with what it plays', async () => {
        const s = await playing();
        const command = await s.run('ana', 'NextBar', INTRO_PLAY);
        const parsed = ControlMessageSchema.parse({
            command,
            type: 'playback',
        });
        expect(parsed).toEqual({ command, type: 'playback' });
        expect(
            RpcPlaybackRunParamSchema.parse({
                bufferPath: 'song.sl',
                play: INTRO_PLAY,
            }).play,
        ).toEqual(INTRO_PLAY);
        expect(() =>
            RpcPlaybackRunParamSchema.parse({
                bufferPath: 'song.sl',
                play: { kind: 'node', label: 'x', nodeId: '' },
            }),
        ).toThrow();
    });

    it("merges another peer's scoped run over the buffer's baseline, not the node", async () => {
        const s = await playing();
        await s.run('ana', 'NextBar', INTRO_PLAY);
        edit('bo', "'e4'", "'g4'");
        expect(s.claimOwners()).toEqual({ [LEAD_FREQ]: 'bo' });
        const command = await s.run('bo', 'NextBar');
        expect(command.audition).toBeUndefined();
        expect(command.source).toContain("$saw('c2')");
        expect(command.source).toContain("$sine('g4')");
        expect(command.source).not.toContain('pad');
        expect(s.returnSource()).toBe(command.source);
    });

    it('goes back to the baseline, with no mark', async () => {
        const s = await playing();
        const baseline = s.returnSource();
        await s.run('ana', 'NextBar', INTRO_PLAY);
        edit('bo', "'e4'", "'g4'");
        const back = await s.run('host', 'NextBar', { kind: 'return' });
        expect(back.audition).toBeUndefined();
        expect(back.source).toBe(baseline);
        expect(back.source).not.toContain("'g4'");
        expect(s.returnSource()).toBe(baseline);
        expect(s.claimOwners()).toEqual({ [LEAD_FREQ]: 'bo' });
    });

    it('goes back to the buffer text when nothing was committed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(START_MS);
        sim = createSessionSim({
            guestPeerIds: ['ana'],
            historyNodes: NODES,
            hostPeerId: 'host',
            initialSource: BUFFER,
            schemas,
        });
        await sim.run('ana', 'Immediate', INTRO_PLAY);
        expect(sim.returnSource()).toBeNull();
        const back = await sim.run('ana', 'NextBar', { kind: 'return' });
        expect(back.source).toBe(BUFFER);
        expect(sim.returnSource()).toBe(BUFFER);
    });

    it('reaches a peer joining before it lands, and after', async () => {
        const s = await playing();
        await s.run('ana', 'NextBar', INTRO_PLAY);
        const pending = lastJoined(s);
        expect(s.joinState().pendingPlayback).toContainEqual(pending);
        expect(pending).toMatchObject({
            audition: { by: 'Ana', nodeId: 'intro' },
            source: INTRO,
        });
        vi.setSystemTime(atBarMs(3.5));
        const landed = s.joinState().lastPlayback;
        expect(s.joinState().pendingPlayback).toEqual([]);
        expect(landed).toMatchObject({ audition: { by: 'Ana' } });
    });

    it('refuses a node the history lacks, leaving what plays', async () => {
        const s = await playing();
        const before = s.broadcasts.length;
        await expect(
            s.run('ana', 'NextBar', {
                kind: 'node',
                label: 'gone',
                nodeId: 'missing',
            }),
        ).rejects.toThrow(/has no version missing/);
        expect(s.broadcasts).toHaveLength(before);
        expect(s.committedSource()).toBe(BUFFER);
    });

    it('refuses a node with a slot that no longer runs, rather than holding it at the buffer', async () => {
        const s = await playing();
        const before = s.broadcasts.length;
        await expect(
            s.run('ana', 'NextBar', {
                kind: 'node',
                label: 'broken',
                nodeId: 'broken',
            }),
        ).rejects.toThrow(/no longer run/);
        expect(s.broadcasts).toHaveLength(before);
    });

    it('goes back to the buffer whose baseline it holds, whichever path Back names', async () => {
        const s = await playing();
        const baseline = s.returnSource();
        await s.run('ana', 'NextBar', INTRO_PLAY);
        const back = await s.run(
            'bo',
            'NextBar',
            { kind: 'return' },
            'other.sl',
        );
        expect(back).toMatchObject({ bufferPath: 'song.sl', source: baseline });
    });

    it('leaves every claim, including its sender’s', async () => {
        const s = await playing();
        edit('ana', "'c2'", "'d2'");
        edit('bo', "'e4'", "'g4'");
        const owners = s.claimOwners();
        expect(owners).toEqual({ [BASS_FREQ]: 'ana', [LEAD_FREQ]: 'bo' });
        const baseline = s.returnSource();
        await s.run('ana', 'NextBar', INTRO_PLAY);
        await s.run('bo', 'NextBeat', INTRO_PLAY);
        expect(s.claimOwners()).toEqual(owners);
        expect(s.returnSource()).toBe(baseline);
    });
});

describe('an audition of another buffer’s node', () => {
    const MAIN = "bass: $saw('c2').track({ gain: 4 })";
    const OTHER = "lead: $sine('e4')";
    const GAIN: SemanticControlIntent = {
        action: { type: 'gain', value: 4.5 },
        bufferPath: 'main.sl',
        kind: 'mixer',
        trackKey: 'bass',
    };

    it('keeps the playing buffer active, its baseline, claims scope and controls', () => {
        const playback = new HostPlaybackController(makeBridge(), vi.fn());
        runPlayback(playback, 'main.sl', MAIN, 'Immediate', 'a');
        const prepared = playback.prepareRun(
            'other.sl',
            OTHER,
            undefined,
            undefined,
            undefined,
            { label: 'intro', nodeId: 'n1' },
        );
        playback.finalizeRun(
            'other.sl',
            'Immediate',
            'ana',
            undefined,
            undefined,
            prepared,
        );
        expect(playback.getActiveBufferPath()).toBe('main.sl');
        expect(playback.isPlayingBuffer('main.sl')).toBe(true);
        expect(playback.isPlayingBuffer('other.sl')).toBe(false);
        expect(playback.returnSource('main.sl')).toBe(MAIN);
        expect(playback.applyLiveControlToCommitted('main.sl', GAIN)).toBe(
            true,
        );
        expect(playback.returnSource('main.sl')).toBe(
            MAIN.replace('gain: 4', 'gain: 4.5'),
        );
    });
});

describe('a live control edit during an audition', () => {
    const KICK = 'kick: $tr808.kick($`x ~ x ~`).track({ gain: 4 })';
    const BASS = "bass: $saw('c2').track({ gain: 4 })";
    const NODE = "bass: $saw('g1').track({ gain: 4 })";
    const BASS_GAIN: SemanticControlIntent = {
        action: { type: 'gain', value: 4.5 },
        bufferPath: 'main.sl',
        kind: 'mixer',
        trackKey: 'bass',
    };
    const MARK = { by: 'Ana', label: 'intro', nodeId: 'intro' };

    it('revises the baseline, never the node that plays', () => {
        const playback = new HostPlaybackController(makeBridge(), vi.fn());
        runPlayback(playback, 'main.sl', `${KICK}\n${BASS}`, 'Immediate', 'a');
        const prepared = playback.prepareRun(
            'main.sl',
            NODE,
            undefined,
            undefined,
            undefined,
            MARK,
        );
        expect(playback.applyLiveControlToCommitted('main.sl', BASS_GAIN)).toBe(
            true,
        );
        const command = playback.finalizeRun(
            'main.sl',
            'NextBar',
            'ana',
            undefined,
            undefined,
            prepared,
        );
        expect(command).toMatchObject({ audition: MARK, source: NODE });
        expect(
            playback.applyLiveControlToCommitted('main.sl', {
                ...BASS_GAIN,
                action: { type: 'gain', value: 3.5 },
            }),
        ).toBe(true);
        expect(playback.getLastPlayback()).toEqual(command);
        expect(playback.returnSource('main.sl')).toBe(
            `${KICK}\n${BASS.replace('gain: 4', 'gain: 3.5')}`,
        );
    });
});
