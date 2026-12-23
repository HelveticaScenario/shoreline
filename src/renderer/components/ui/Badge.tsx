import type { HTMLAttributes, ReactNode } from 'react';
import { classNames } from './classNames';

export type BadgeTone =
    'neutral' | 'accent' | 'success' | 'warning' | 'error' | 'info';

export type BadgeVariant = 'subtle' | 'outline';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
    tone?: BadgeTone;
    variant?: BadgeVariant;
    pill?: boolean;
    children: ReactNode;
}

export function Badge({
    tone = 'neutral',
    variant = 'subtle',
    pill = false,
    className,
    children,
    ...rest
}: BadgeProps) {
    const classes = classNames(
        'ui-badge',
        tone !== 'neutral' && `ui-badge--${tone}`,
        variant !== 'subtle' && `ui-badge--${variant}`,
        pill && 'ui-badge--pill',
        className,
    );
    return (
        <span className={classes} {...rest}>
            {children}
        </span>
    );
}
