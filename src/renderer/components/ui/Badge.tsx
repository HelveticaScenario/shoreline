import type { HTMLAttributes, ReactNode } from 'react';

export type BadgeTone =
    'neutral' | 'accent' | 'success' | 'warning' | 'error' | 'info';

export type BadgeVariant = 'subtle' | 'outline' | 'solid';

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
    const classes = [
        'ui-badge',
        tone !== 'neutral' ? `ui-badge--${tone}` : '',
        variant !== 'subtle' ? `ui-badge--${variant}` : '',
        pill ? 'ui-badge--pill' : '',
        className ?? '',
    ]
        .filter(Boolean)
        .join(' ');
    return (
        <span className={classes} {...rest}>
            {children}
        </span>
    );
}
