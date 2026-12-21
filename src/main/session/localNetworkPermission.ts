import * as dgram from 'node:dgram';
import * as dns from 'node:dns';
import * as os from 'node:os';

/** The discard service, which ignores anything sent to it. */
const DISCARD_PORT = 9;

function toNumber(ipv4: string): number {
    return ipv4
        .split('.')
        .reduce((value, part) => value * 256 + Number(part), 0);
}

function toAddress(value: number): string {
    return [24, 16, 8, 0].map((shift) => (value >>> shift) & 0xff).join('.');
}

/**
 * One address besides this computer's own on each IPv4 network it is joined
 * to. DNS servers are skipped, because macOS lets every app reach those
 * without the local network permission.
 */
export function neighborAddresses(
    interfaces: ReturnType<typeof os.networkInterfaces>,
    dnsServers: readonly string[],
): string[] {
    const neighbors: string[] = [];
    for (const info of Object.values(interfaces).flat()) {
        if (!info || info.internal || info.family !== 'IPv4') {
            continue;
        }
        const mask = toNumber(info.netmask);
        const network = (toNumber(info.address) & mask) >>> 0;
        const broadcast = (network | ~mask) >>> 0;
        for (let host = network + 1; host < broadcast; host++) {
            const address = toAddress(host);
            if (address !== info.address && !dnsServers.includes(address)) {
                neighbors.push(address);
                break;
            }
        }
    }
    return neighbors;
}

/**
 * Makes macOS ask the user for the local network permission, if it has not yet.
 *
 * macOS asks only when an app first reaches out to its network, and drops what
 * the app sends there until the user allows it. A host only ever answers its
 * guests, so without this it would be asked while a guest's connection is
 * already timing out. Connecting a UDP socket counts as reaching out but sends
 * nothing.
 */
export function askForLocalNetwork(): void {
    if (process.platform !== 'darwin') {
        return;
    }
    for (const address of neighborAddresses(
        os.networkInterfaces(),
        dns.getServers(),
    )) {
        const socket = dgram.createSocket('udp4');
        // The connect fails while the permission is missing.
        socket.on('error', () => {});
        socket.connect(DISCARD_PORT, address, () => socket.close());
    }
}
