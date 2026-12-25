/**
 * Gives a packaged macOS app an executable UUID of its own.
 *
 * macOS tells apps apart by this UUID when it records who may use the local
 * network. Every app built on one Electron release carries that release's
 * UUID, so macOS files the permission under another app's name, never asks the
 * user, and blocks the app from every device on their network.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const MH_MAGIC_64 = 0xfeedfacf;
const LC_UUID = 0x1b;
const HEADER_SIZE = 32;

/** The offset of the UUID in a thin 64-bit Mach-O file. */
function uuidOffset(binary) {
    if (binary.readUInt32LE(0) !== MH_MAGIC_64) {
        throw new Error('not a thin 64-bit Mach-O executable');
    }
    const commandCount = binary.readUInt32LE(16);
    let offset = HEADER_SIZE;
    for (let i = 0; i < commandCount; i++) {
        if (binary.readUInt32LE(offset) === LC_UUID) {
            return offset + 8;
        }
        offset += binary.readUInt32LE(offset + 4);
    }
    throw new Error('the executable has no UUID');
}

/**
 * Whether the executable at `file` has a UUID `setMachoUuid` wrote: version 8,
 * which linkers never write.
 */
export function hasOwnMachoUuid(file) {
    const binary = fs.readFileSync(file);
    return binary[uuidOffset(binary) + 6] >> 4 === 8;
}

/**
 * Replaces the UUID of the executable at `file` with one derived from it and
 * `appName`, so each app keeps the same UUID until its Electron changes. This
 * breaks the file's signature, so it must run before signing.
 */
export function setMachoUuid(file, appName) {
    const binary = fs.readFileSync(file);
    const offset = uuidOffset(binary);
    const uuid = createHash('sha256')
        .update(binary.subarray(offset, offset + 16))
        .update(appName)
        .digest()
        .subarray(0, 16);
    // Marks a name-based UUID (version 8, RFC 9562 variant).
    uuid[6] = (uuid[6] & 0x0f) | 0x80;
    uuid[8] = (uuid[8] & 0x3f) | 0x80;
    uuid.copy(binary, offset);
    fs.writeFileSync(file, binary);
}
