import type { SourceSpan, TrackStatement } from '../ast';
import { labelParts, splitTrackPrefix } from '../trackLabels';
import {
    committedText,
    committedWith,
    takeFacet,
    type DiffContext,
    type TextReplace,
} from './context';
import { diffAndSpliceRoot } from './expressions';

/**
 * Diffs two track statements: mute/solo (`state`), the `$group`/`$bus`
 * suffix (`routing`), and the body. Returns the spliced committed statement.
 */
export function diffAndSpliceTrack(
    cTrack: TrackStatement,
    lTrack: TrackStatement,
    ctx: DiffContext,
): string {
    const [cPrefixLen, cState] = splitTrackPrefix(cTrack.label.raw);
    const [lPrefixLen, lState] = splitTrackPrefix(lTrack.label.raw);
    const cParts = labelParts(cTrack.label.raw);
    const lParts = labelParts(lTrack.label.raw);

    let nextPrefix = cTrack.label.raw.slice(0, cPrefixLen);
    let nextSuffix = cParts.suffix;
    let labelChanged = false;

    if (cState.mute !== lState.mute || cState.solo !== lState.solo) {
        const stateEnd = lTrack.label.start + lPrefixLen + lParts.name.length;
        const label = lState.solo ? 'solo' : lState.mute ? 'mute' : 'mute/solo';
        if (
            takeFacet(
                ctx,
                'state',
                'modified',
                label,
                {
                    end: stateEnd,
                    start: lTrack.label.start,
                },
                {
                    end: cTrack.label.start + cPrefixLen + cParts.name.length,
                    start: cTrack.label.start,
                },
            )
        ) {
            nextPrefix = lTrack.label.raw.slice(0, lPrefixLen);
            labelChanged = true;
        }
    }

    if (cParts.suffix !== lParts.suffix) {
        const dollarIdx = lTrack.label.raw.indexOf('$', lPrefixLen);
        const span: SourceSpan =
            dollarIdx !== -1
                ? {
                      end: lTrack.label.end,
                      start: lTrack.label.start + dollarIdx,
                  }
                : { end: lTrack.label.end, start: lTrack.label.end };
        const cSuffix =
            cParts.suffix === null
                ? null
                : {
                      end: cTrack.label.end,
                      start:
                          cTrack.label.start +
                          cTrack.label.raw.indexOf('$', cPrefixLen),
                  };
        const kind =
            lParts.suffix === null
                ? 'removed'
                : cParts.suffix === null
                  ? 'added'
                  : 'modified';
        if (takeFacet(ctx, 'routing', kind, 'routing', span, cSuffix)) {
            nextSuffix = lParts.suffix;
            labelChanged = true;
        }
    }

    const nextBody = diffAndSpliceRoot(cTrack.body, lTrack.body, 'body', ctx);
    if (!ctx.selected) {
        return '';
    }

    const replacements: TextReplace[] = [];
    if (labelChanged) {
        const baseName = cTrack.label.raw.slice(
            cPrefixLen,
            cParts.suffix !== null
                ? cTrack.label.raw.indexOf('$', cPrefixLen)
                : cTrack.label.raw.length,
        );
        const withSuffix =
            nextSuffix !== null ? `${baseName}$${nextSuffix}` : baseName;
        replacements.push({
            end: cTrack.label.end,
            start: cTrack.label.start,
            text: nextPrefix + withSuffix,
        });
    }
    if (nextBody !== committedText(ctx, cTrack.body)) {
        replacements.push({
            end: cTrack.body.end,
            start: cTrack.body.start,
            text: nextBody,
        });
    }
    return committedWith(
        ctx,
        { end: ctx.committedSource.length, start: 0 },
        replacements,
    );
}
