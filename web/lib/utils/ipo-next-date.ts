export interface NextDateInput {
  status: string;
  openDate: string | null;
  closeDate: string | null;
  allotmentDate: string | null;
  listingDate: string | null;
}

function short(d: string): string {
  return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

/** The one date a reader needs next, by stage; null when it is not declared yet or nothing is left (a listed IPO). */
export function nextDateLabel(i: NextDateInput): string | null {
  switch (i.status) {
    case 'UPCOMING':
      return i.openDate ? `Opens ${short(i.openDate)}` : null;
    case 'OPEN':
      return i.closeDate ? `Closes ${short(i.closeDate)}` : null;
    case 'CLOSED':
      return i.allotmentDate ? `Allotment ${short(i.allotmentDate)}` : null;
    default:
      return null;
  }
}
