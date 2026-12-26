import { Star } from 'lucide-react';
import { useStarNotice } from './starNoticeStore';
import './StarNotice.css';

/** Says in the header what a star was given to. */
export function StarNotice() {
    const message = useStarNotice();
    return (
        message !== null && (
            <span className="star-notice" role="status">
                <Star size={12} aria-hidden />
                {message}
            </span>
        )
    );
}
