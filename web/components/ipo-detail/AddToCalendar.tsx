import { CalendarPlus } from 'lucide-react';
import { buildIpoEvents, type IpoCalendarInput } from '@/lib/calendar/ipo-ics';

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipodhan.com';

/** Live-feed links: the calendar re-reads the feed, so a changed date moves the event. */
export function AddToCalendar({ ipo }: { ipo: IpoCalendarInput }) {
  if (!buildIpoEvents(ipo).some((e) => !e.cancelled)) return null;

  const feed = `${BASE_URL}/ipos/${ipo.slug}/calendar.ics`;
  const webcal = feed.replace(/^https?:/, 'webcal:');
  const google = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`;
  const link =
    'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border px-4 text-sm font-medium hover:bg-muted';

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="add-to-calendar">
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <CalendarPlus className="h-4 w-4" aria-hidden="true" /> Add dates to calendar
      </span>
      <a href={google} target="_blank" rel="noopener noreferrer" className={link}>
        Google Calendar
      </a>
      <a href={webcal} className={link}>
        Apple / Outlook
      </a>
      <a href={`/ipos/${ipo.slug}/calendar.ics`} download className={link}>
        Download .ics
      </a>
    </div>
  );
}
