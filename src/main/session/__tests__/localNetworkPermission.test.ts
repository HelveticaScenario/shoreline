import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { neighborAddresses } from '../localNetworkPermission';

function ipv4(
    address: string,
    netmask: string,
    internal = false,
): NetworkInterfaceInfo {
    return {
        address,
        cidr: null,
        family: 'IPv4',
        internal,
        mac: '00:00:00:00:00:00',
        netmask,
    };
}

describe('neighborAddresses', () => {
    it('picks one address on each network', () => {
        expect(
            neighborAddresses(
                {
                    en0: [ipv4('192.168.1.179', '255.255.255.0')],
                    en1: [ipv4('10.0.7.5', '255.255.252.0')],
                },
                [],
            ),
        ).toEqual(['192.168.1.1', '10.0.4.1']);
    });

    it('skips this computer and DNS servers', () => {
        expect(
            neighborAddresses({ en0: [ipv4('192.168.1.2', '255.255.255.0')] }, [
                '192.168.1.1',
            ]),
        ).toEqual(['192.168.1.3']);
    });

    it('skips loopback, IPv6 and networks without other computers', () => {
        expect(
            neighborAddresses(
                {
                    en0: [
                        {
                            address: 'fe80::1',
                            cidr: null,
                            family: 'IPv6',
                            internal: false,
                            mac: '00:00:00:00:00:00',
                            netmask: 'ffff:ffff:ffff:ffff::',
                            scopeid: 14,
                        },
                    ],
                    lo0: [ipv4('127.0.0.1', '255.0.0.0', true)],
                    utun4: [ipv4('100.64.0.9', '255.255.255.255')],
                },
                [],
            ),
        ).toEqual([]);
    });
});
