import { useEffect, useState } from 'react';
import electronAPI from '../electronAPI';
import type { LanguageStatus } from '../../shared/languageTooling';
import { Banner, Button } from './ui';
import './LanguageStatusPill.css';

interface Notice {
    text: string;
    /** What went wrong, in the tooling's own words. */
    detail?: string;
    retry?: boolean;
    /** Nothing fixes itself: the notice takes a row of its own. */
    banner?: boolean;
}

function noticeFor(status: LanguageStatus): Notice | null {
    switch (status.server) {
        case 'restarting':
            return { text: 'Language service restarting…' };
        case 'failed':
            return {
                banner: true,
                detail: status.message,
                retry: true,
                text: 'Language service stopped',
            };
    }
    switch (status.typeChecker) {
        case 'restarting':
            return { text: 'Type checker restarting…' };
        case 'paused':
            return {
                detail: status.message,
                retry: true,
                text: 'Type checking paused',
            };
        case 'missing':
            return {
                banner: true,
                detail: status.message,
                retry: true,
                text: 'Type checking is unavailable',
            };
    }
    switch (status.declarations) {
        case 'stale':
            return {
                detail: "The DSL's types could not be rebuilt, so patches are checked against the last ones that worked.",
                text: 'Types may be out of date',
            };
        case 'missing':
            return {
                detail: "The DSL's types could not be made, so patches are checked without them.",
                text: 'Types are unavailable',
            };
    }
    return null;
}

/**
 * Says when the language service or its type checker is not working, or when
 * the DSL's types could not be made. What plays goes on meanwhile, and runs
 * wait. Hidden while all works or first starts.
 */
export function LanguageStatusPill() {
    const [status, setStatus] = useState<LanguageStatus | null>(null);

    useEffect(() => electronAPI.languageServer.onStatus(setStatus), []);

    const notice = status && noticeFor(status);
    if (!notice) {
        return null;
    }
    const { banner, detail, retry, text } = notice;
    const retryButton = retry && (
        <Button
            size="sm"
            onClick={() =>
                void electronAPI.languageServer.retry().catch(console.error)
            }
        >
            Retry
        </Button>
    );

    if (banner) {
        return (
            <Banner
                tone="warning"
                className="language-status-banner"
                role="alert"
                actions={retryButton}
            >
                <span className="language-status-text">
                    {detail ? `${text}: ${detail}` : text}
                </span>
            </Banner>
        );
    }

    return (
        <div
            className="ui-status-pill language-status"
            role="status"
            title={detail}
        >
            <span className="language-status-text">{text}</span>
            {retryButton}
        </div>
    );
}
