import React from 'react';
import Link from 'next/link';
import { ipoPageHref } from '@/lib/ipo-detail/ipo-page-href';

interface IpoPageLinkProps {
  slug: string;
  offeringType: string | null | undefined;
  /** Styling of the link; a row with no page gets `plainClassName` instead, so it does not look clickable. */
  className?: string;
  plainClassName?: string;
  children: React.ReactNode;
}

export function IpoPageLink({ slug, offeringType, className, plainClassName, children }: IpoPageLinkProps) {
  const href = ipoPageHref(slug, offeringType);
  if (!href) return <span className={plainClassName}>{children}</span>;
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}
