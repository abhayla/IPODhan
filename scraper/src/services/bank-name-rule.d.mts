type Rule = (role: string | null | undefined, name: string | null | undefined) => string | null;
export declare const BANK_ROLES: ReadonlySet<string>;
export declare const bankNameShapeViolation: Rule;
export declare const bankNameGarbleViolation: Rule;
export declare const bankNameRegisterViolation: Rule;
export declare const bankNameWriteViolation: Rule;
export declare function splitJoinedBankName(role: string | null | undefined, name: string): string[] | null;
export declare function bankNamesIn(role: string | null | undefined, name: string): string[];
