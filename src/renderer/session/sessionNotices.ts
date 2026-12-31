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

export const noticeMessage = ({ path }: SessionNotice): string =>
    `The host kept ${sessionTabName(path)} open`;
