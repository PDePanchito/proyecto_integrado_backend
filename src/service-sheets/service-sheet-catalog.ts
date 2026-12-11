// Source: prototype FYAG, js/app.js:128 (checkLabels); required in sheetForm:140.
export const serviceSheetCatalog = Object.freeze({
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
