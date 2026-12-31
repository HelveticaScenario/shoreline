import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';

const ADJECTIVES = [
    'amber',
    'brine',
    'cedar',
    'coral',
    'drift',
    'dusk',
    'ferry',
    'flint',
    'glint',
    'kelp',
    'mist',
    'moss',
    'north',
    'ochre',
    'pearl',
    'quartz',
    'reef',
    'salt',
    'shoal',
    'slate',
    'solar',
    'spark',
    'swell',
    'tidal',
];

const NOUNS = [
    'atoll',
    'basin',
    'cove',
    'crest',
    'delta',
    'dune',
    'fjord',
    'harbor',
    'inlet',
    'jetty',
    'lagoon',
    'ledge',
    'marsh',
    'pier',
    'plume',
    'point',
    'ridge',
    'shelf',
    'shore',
    'sound',
    'spit',
    'spray',
    'surf',
    'tide',
];

/**
 * Keeps releases whose session protocols differ from meeting. A protocol change
 * raises the version only while it equals the latest full release's: dev and
 * canary builds are assumed to be up to date.
 */
const TOPIC_NAMESPACE = 'shoreline-session-v2:';
const GUEST_KEY_NAMESPACE = 'shoreline-guest-v1:';
const HOST_SEED_NAMESPACE = 'shoreline-host-seed-v1:';

/**
 * Generate a human-readable room code with ~41 bits of entropy
 * (`adj-noun-xxxxxxxx`, 24 * 24 * 2^32 ≈ 2.47e12 combinations).
 */
export function generateRoomCode(): string {
    const adj = ADJECTIVES[randomInt(ADJECTIVES.length)];
    const noun = NOUNS[randomInt(NOUNS.length)];
    const token = randomBytes(4).toString('hex');
    return `${adj}-${noun}-${token}`;
}

export function normalizeRoomCode(raw: string): string {
    return raw.trim().toLowerCase().replace(/\s+/g, '-');
}

export function topicFromRoomCode(roomCode: string): Buffer {
    const normalized = normalizeRoomCode(roomCode);
    if (!normalized) {
        throw new Error('Room code cannot be empty');
    }
    return createHash('sha256')
        .update(TOPIC_NAMESPACE + normalized)
        .digest();
}

/**
 * The key a guest gives the host so a rejoin gets its old peer id back. It
 * differs per room, so hosts cannot recognise a guest across sessions.
 */
export function guestKeyFor(roomCode: string, installIdentity: string): string {
    return createHmac('sha256', installIdentity)
        .update(GUEST_KEY_NAMESPACE + normalizeRoomCode(roomCode))
        .digest('hex');
}

/**
 * What a host's connection key in a room comes from, so a guest that lost it
 * recognises it when it hosts that room again. No other room gets that key.
 */
export function hostSeedFor(roomCode: string, installIdentity: string): Buffer {
    return createHmac('sha256', installIdentity)
        .update(HOST_SEED_NAMESPACE + normalizeRoomCode(roomCode))
        .digest();
}
