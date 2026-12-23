/**
 * Which of a session's runs this window plays. A run is told by its `seq`,
 * which starts over in each session.
 */
export class SessionPlayhead {
    private session: string | null = null;
    private played: number | null = null;
    private readonly unplayed = new Set<number>();

    /** The host sent run `seq` of `session`. */
    received(session: string | null, seq: number): void {
        if (session !== this.session) {
            this.reset();
            this.session = session;
        }
        this.unplayed.add(seq);
    }

    /** The engine took run `seq`, or one from outside the session. */
    applied(seq: number | undefined): void {
        if (seq === undefined) {
            this.reset();
            return;
        }
        this.played = seq;
        for (const other of this.unplayed) {
            if (other <= seq) {
                this.unplayed.delete(other);
            }
        }
    }

    reset(): void {
        this.played = null;
        this.unplayed.clear();
    }

    /**
     * Whether what this window plays is run `seq`. One a host never received
     * is what it already played when the session began.
     */
    isAt(seq: number, isHost: boolean): boolean {
        return this.played === null
            ? isHost && !this.unplayed.has(seq)
            : this.played === seq;
    }
}
