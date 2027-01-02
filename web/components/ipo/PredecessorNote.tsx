import React from 'react';

/** Beside figures that include an earlier business; renders nothing without a statement. */
export function PredecessorNote({ text }: { text: string | null | undefined }): React.ReactElement | null {
  if (!text) return null;
  return (
    <p className="mb-2.5 mt-2 rounded-lg border border-border bg-muted/50 p-2.5 text-[13px] font-medium" data-testid="predecessor-note">
      {text}
    </p>
  );
}
