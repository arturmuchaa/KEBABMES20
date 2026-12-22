/** Klucz własnej nazwy całego wyrobu; podany zamiast id receptury daje tę nazwę. */
export const kluczWyrobu = (rodzajId?: string | null, recepturaId?: string | null) => `${rodzajId ?? ''}|${recepturaId ?? ''}`
