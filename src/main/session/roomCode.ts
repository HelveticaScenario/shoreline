import { createHash, randomBytes } from 'node:crypto';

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

const TOPIC_NAMESPACE = 'shoreline-session-v1:';

/**
 * Generate a human-readable room code with ~41 bits of entropy
 * (`adj-noun-xxxxxxxx`, 24 * 24 * 2^32 ≈ 2.47e12 combinations).
 */
export function generateRoomCode(): string {
    const bytes = randomBytes(6);
    const adj = ADJECTIVES[bytes[0] % ADJECTIVES.length];
    const noun = NOUNS[bytes[1] % NOUNS.length];
    const token = bytes.subarray(2, 6).toString('hex');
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
