'use client';

import { useState } from 'react';
import { Share2 } from 'lucide-react';

/** Native share sheet on phones; copies the page link where there is none. */
export function ShareButton({ title }: { title: string }) {
  const [copied, setCopied] = useState(false);

  async function share() {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
      } catch {
        // dismissing the share sheet is not an error
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this link', url);
    }
  }

  return (
    <button
      type="button"
      onClick={share}
      data-testid="share-button"
      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border px-4 text-sm font-medium hover:bg-muted"
    >
      <Share2 className="h-4 w-4" aria-hidden="true" />
      {copied ? 'Link copied' : 'Share'}
    </button>
  );
}
