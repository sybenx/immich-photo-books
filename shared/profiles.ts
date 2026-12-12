// Printer profiles. Numbers marked "confirm" must be checked in the printer's own calculator
// before the profile is used for a real order (SPEC.md, open questions).

export interface Profile {
  id: string;
  label: string;           // what people see
  printer: string;
  trimIn: number;          // square trim size, inches
  bleedIn: number;         // confirm
  safeIn: number;          // confirm
  minPages: number;
  maxPages: number;
  evenPages: boolean;
}

export const PROFILES: Record<string, Profile> = {
  'blurb-small-square': {
    id: 'blurb-small-square',
    label: '7 × 7 in softcover',
    printer: 'Blurb',
    trimIn: 7,
    bleedIn: 0.125,
    safeIn: 0.25,
    minPages: 20,
    maxPages: 140,
    evenPages: true,
  },
};

export const DEFAULT_PROFILE = 'blurb-small-square';
