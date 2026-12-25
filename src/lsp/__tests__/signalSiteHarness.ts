import { HINT_TIMEOUT_MS } from '../checker';
import { signalSiteTablesOf } from '../siteTables';
import { collectSignalSites } from '../signalSites/collectSites';
import { walkWithTypes } from '../signalSites/typeReader';
import type { SignalSite } from '../signalSites/types';
import { getRealDeclarations } from './lspTestHarness';
import { client } from './sharedClient';

const { schemas } = getRealDeclarations();
let opened = 0;

/** The sites in `source`. */
export async function collect(source: string): Promise<SignalSite[]> {
    const uri = `file:///sites-${opened++}.sl`;
    client.open(uri, source);
    const { checker, docs } = client.server['services'];
    const doc = docs.get(uri)!;
    const { signal } = new AbortController();
    const everything = { end: source.length, start: 0 };
    const sites = await walkWithTypes(
        (typeOf) =>
            collectSignalSites(
                doc.parsed.program,
                typeOf,
                signalSiteTablesOf(schemas),
                everything,
            ),
        (ask) =>
            checker.withChecker(
                doc,
                { signal, timeoutMs: HINT_TIMEOUT_MS * 10 },
                ask,
            ),
    );
    client.close(uri);
    return sites;
}

/** Each site as `<text before the hint>‹output›`, in source order. */
export async function hints(source: string): Promise<string[]> {
    return (await collect(source))
        .sort((a, b) => a.end - b.end)
        .map((site) => {
            const lineStart = source.lastIndexOf('\n', site.end - 1) + 1;
            const before = source.slice(lineStart, site.end).trim();
            return `${before.slice(-12)}‹${site.output ?? '?'}›`;
        });
}
