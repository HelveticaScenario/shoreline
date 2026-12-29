import { FlaskConical, ShieldAlert } from 'lucide-react';
import {
    adjectives,
    animals,
    uniqueNamesGenerator,
} from 'unique-names-generator';

const DEFAULT_NAME_KEY = 'shoreline.session.displayName';

export function generateDisplayName(): string {
    return uniqueNamesGenerator({
        dictionaries: [adjectives, animals],
        length: 2,
        separator: ' ',
        style: 'capital',
    });
}

export function loadDisplayName(): string {
    try {
        const stored = localStorage.getItem(DEFAULT_NAME_KEY)?.trim();
        if (stored) {
            return stored;
        }
        const generated = generateDisplayName();
        localStorage.setItem(DEFAULT_NAME_KEY, generated);
        return generated;
    } catch {
        return generateDisplayName();
    }
}

export function persistDisplayName(name: string): void {
    try {
        localStorage.setItem(DEFAULT_NAME_KEY, name);
    } catch {
        // Ignore storage errors in restricted contexts.
    }
}

export function ExperimentalBanner() {
    return (
        <div className="session-experimental-banner" role="note">
            <div className="session-experimental-heading">
                <FlaskConical size={15} aria-hidden="true" />
                <span>Experimental</span>
            </div>
            <p className="session-experimental-text">
                Multiplayer live sessions are an early preview. Ableton Link is
                disabled while in a session.
            </p>
            <div className="session-security-note">
                <ShieldAlert size={13} aria-hidden="true" />
                <span>
                    <strong>Only join or host with people you trust.</strong>{' '}
                    Everyone can edit the host&apos;s files, though only the
                    host can save them, and synced patches execute JavaScript on
                    every participant&apos;s machine.
                </span>
            </div>
        </div>
    );
}
