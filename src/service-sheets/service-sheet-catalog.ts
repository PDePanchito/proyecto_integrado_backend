import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Catalog = Readonly<{
  catalogVersion: number;
  serviceTypes: readonly Readonly<{
    id: string; label: string; enabledInProduction: boolean; checklistVersion: number;
    checklist: readonly Readonly<{ id: string; label: string; required: boolean }>[];
  }>[];
}>;

// Source: prototype FYAG, js/app.js:128 (checkLabels); required in sheetForm:140.
const defaultCatalog = Object.freeze({
  catalogVersion: 1,
  serviceTypes: Object.freeze([Object.freeze({
    id: 'PLACEHOLDER_SERVICE_TYPE_1', label: 'PLACEHOLDER_SERVICE_TYPE_1',
    enabledInProduction: false, checklistVersion: 1,
    checklist: Object.freeze([
      Object.freeze({ id: 'safety', label: 'Revisé las condiciones de seguridad', required: true }),
      Object.freeze({ id: 'operation', label: 'Comprobé el funcionamiento del equipo', required: true }),
      Object.freeze({ id: 'cleanup', label: 'Dejé el área de trabajo limpia', required: true }),
    ]),
  })]),
});

function loadDemoCatalog(): Catalog {
  // The checkout's single fixture is at the same relative path from src and compiled dist.
  const catalog: Catalog = JSON.parse(readFileSync(join(__dirname, '../../test/fixtures/service-sheet-trial-catalog.json'), 'utf8'));
  for (const type of catalog.serviceTypes) {
    for (const item of type.checklist) Object.freeze(item);
    Object.freeze(type.checklist);
    Object.freeze(type);
  }
  Object.freeze(catalog.serviceTypes);
  return Object.freeze(catalog);
}

export const serviceSheetCatalog: Catalog = process.env.SERVICE_SHEET_DEMO_CATALOG === 'true' ? loadDemoCatalog() : defaultCatalog;
