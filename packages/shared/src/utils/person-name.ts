import { cannotBeName } from './name-check';

/** Words a document prints around a name; a "name" carrying one is a misread column or a company. */
const NOT_A_PERSON =
  /\b(company|secretary|compliance|officer|shares?|account|beneficiary|respective|limited|ltd|llp|e-?mail|telephone|registrar|website)\b/i;

/** The designation printed straight after the name, which is not part of it. */
const DESIGNATION_TAIL = /[\s.,;(-]+(company\s+secretary|compliance\s+officer)\b.*$/i;

/** A stored person name as a reader may see it, or null when it is not a name. */
export function personNameShown(raw: string | null | undefined): string | null {
  const name = (raw ?? '').replace(DESIGNATION_TAIL, '').trim();
  if (cannotBeName(name) || /\d|@/.test(name) || NOT_A_PERSON.test(name)) return null;
  return name;
}
