import type { ValidationError } from '@modular/core';
import type { ErrorAction } from '../app/hooks/usePatchErrors';
import { Banner, Button, IconButton } from './ui';

interface ErrorDisplayProps {
    error: string | null;
    action?: ErrorAction | null;
    errors?: ValidationError[] | null;
    onDismiss: () => void;
}

export function ErrorDisplay({
    action,
    error,
    errors,
    onDismiss,
}: ErrorDisplayProps) {
    if (!error && (!errors || errors.length === 0)) {
        return null;
    }

    return (
        <Banner
            tone="error"
            className="error-display"
            role="alert"
            actions={
                <>
                    {action && (
                        <Button
                            size="xs"
                            onClick={() => {
                                onDismiss();
                                action.run();
                            }}
                        >
                            {action.label}
                        </Button>
                    )}
                    <IconButton onClick={onDismiss} aria-label="Dismiss error">
                        ×
                    </IconButton>
                </>
            }
        >
            <div className="error-content">
                <span className="error-icon">⚠</span>
                <div className="error-messages">
                    {error && <pre className="error-message">{error}</pre>}
                    {errors && errors.length > 0 && (
                        <ul className="validation-errors">
                            {errors.map((err, i) => (
                                <li key={i} className="validation-error">
                                    <div className="validation-error-main">
                                        <strong>{err.message}</strong>
                                        {err.location && (
                                            <span className="error-location">
                                                {' '}
                                                at {err.location}
                                            </span>
                                        )}
                                    </div>
                                    {err.expectedType && (
                                        <div className="validation-error-expected">
                                            Expected: {err.expectedType}
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>
        </Banner>
    );
}
