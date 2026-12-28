/**
 * The registered office line. The stored address usually ends with its own city, state and PIN,
 * so a part is added only when the address does not already say it.
 */
export interface CompanyAddressParts {
  companyAddress: string | null;
  companyCity: string | null;
  companyState: string | null;
  companyPincode: string | null;
}

const SPELLINGS: ReadonlyArray<readonly string[]> = [
  ['odisha', 'orissa'],
  ['puducherry', 'pondicherry'],
  ['uttarakhand', 'uttaranchal'],
  ['bengaluru', 'bangalore'],
  ['mumbai', 'bombay'],
  ['gurugram', 'gurgaon'],
  ['chittorgarh', 'chittaurgarh'],
];

const words = (s: string): string => ` ${s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()} `;

export function formatCompanyAddress(data: CompanyAddressParts): string | null {
  const address = data.companyAddress?.trim().replace(/[\s,]+$/, '') ?? '';
  const pin = data.companyPincode?.replace(/\D/g, '') ?? '';
  // A PIN inside the address means it is already a whole postal address.
  if (pin && address.replace(/(\d)\s+(?=\d)/g, '$1').includes(pin)) return address;
  const said = words(address);
  const missing = [data.companyCity, data.companyState, data.companyPincode].filter((part): part is string => {
    if (!part?.trim()) return false;
    const name = words(part).trim();
    const names = SPELLINGS.find((group) => group.includes(name)) ?? [name];
    return !names.some((n) => said.includes(` ${n} `));
  });
  const line = [address, ...missing].filter(Boolean).join(', ');
  return line || null;
}
