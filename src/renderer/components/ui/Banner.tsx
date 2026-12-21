import type { HTMLAttributes, ReactNode } from 'react';

export type NoticeTone = 'neutral' | 'accent' | 'info' | 'warning' | 'error';

export interface BannerProps extends HTMLAttributes<HTMLDivElement> {
    tone?: NoticeTone;
    placement?: 'bar' | 'bottom' | 'toast';
    actions?: ReactNode;
    children: ReactNode;
}

export function Banner({
    tone = 'neutral',
    placement = 'bar',
    actions,
    className,
    children,
    ...rest
}: BannerProps) {
    const classes = [
        'ui-banner',
        tone !== 'neutral' ? `ui-banner--${tone}` : '',
        placement !== 'bar' ? `ui-banner--${placement}` : '',
        className ?? '',
    ]
        .filter(Boolean)
        .join(' ');

    return (
        <div className={classes} {...rest}>
            <div className="ui-banner-content">{children}</div>
            {actions && <div className="ui-banner-actions">{actions}</div>}
        </div>
    );
}

export interface CalloutProps extends HTMLAttributes<HTMLDivElement> {
    tone?: NoticeTone;
    children: ReactNode;
}

export function Callout({
    tone = 'neutral',
    className,
    children,
    ...rest
}: CalloutProps) {
    const classes = [
        'ui-callout',
        tone !== 'neutral' ? `ui-callout--${tone}` : '',
        className ?? '',
    ]
        .filter(Boolean)
        .join(' ');
    return (
        <div className={classes} {...rest}>
            {children}
        </div>
    );
}
