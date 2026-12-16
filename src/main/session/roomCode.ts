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

export function generateRoomCode(): string {
    const bytes = randomBytes(4);
    const adj = ADJECTIVES[bytes[0] % ADJECTIVES.length];
    const noun = NOUNS[bytes[1] % NOUNS.length];
    const num = ((bytes[2] << 8) | bytes[3]) % 10000;
    return `${adj}-${String(num).padStart(4, '0')}-${noun}`;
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
