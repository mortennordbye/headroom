import type { HTMLAttributes, ReactNode } from 'react';

interface SectionLabelProps extends HTMLAttributes<HTMLElement> {
  /** `h2` where the label is the title of a card; the default is a plain label. */
  as?: 'div' | 'h2';
  icon?: ReactNode;
  children: ReactNode;
}

export function SectionLabel({ as: Tag = 'div', icon, children, className = '', ...rest }: SectionLabelProps) {
  return (
    <Tag
      className={`flex items-center gap-2 min-w-0 text-[11px] font-semibold uppercase tracking-[0.14em] ${className}`}
      style={{ color: 'var(--text-3)' }}
      {...rest}
    >
      {icon && <span className="flex items-center [&_svg]:w-3 [&_svg]:h-3">{icon}</span>}
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </Tag>
  );
}
