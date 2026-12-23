import {
    fromUntitledSessionPath,
    isSessionUntitledPath,
} from '../../shared/sessionPaths';
import type { SessionNotice } from '../../shared/sessionTypes';

/** The name shown for the tab of session path `path`. */
export const sessionTabName = (path: string): string =>
    isSessionUntitledPath(path)
        ? (fromUntitledSessionPath(path) ?? path)
        : (path.split('/').at(-1) ?? path);

export function noticeMessage(notice: SessionNotice): string {
    switch (notice.kind) {
        case 'closeDeclined':
            return `The host kept ${sessionTabName(notice.path)} open`;
        case 'updateDropped':
            return notice.isPartial
                ? `Part of your update was dropped when ${notice.by} cancelled`
                : `Your update was dropped when ${notice.by} cancelled`;
    }
}
