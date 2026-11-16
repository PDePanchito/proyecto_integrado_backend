export const accountRoles = [
  'management', 'finance', 'warehouse', 'supervisor', 'technician', 'reader',
] as const;

export type AccountRole = (typeof accountRoles)[number];
