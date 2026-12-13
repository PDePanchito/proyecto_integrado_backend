import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { JobCostsExportFormat } from './costing-input';
import type { JobCostsService } from './job-costs.service';

export type JobCostsSnapshot = Awaited<ReturnType<JobCostsService['getForExport']>>;

export type JobCostsReportData = {
  jobCode: string;
  jobName: string;
  jobStatusLabel: string;
  queriedAtText: string;
  materialsAmount: string;
  movementCount: number;
  laborHours: string | null;
  laborAmount: string | null;
  laborContributionCount: number;
  realCostAmount: string;
  partialLabel: 'Completo' | 'Costo parcial';
  partial: boolean;
  budgetAmount: string | null;
  estimatedMarginAmount: string | null;
  collectedAmount: string | null;
  safeFilenameBase: string;
};

const WIN_ANSI_EXTRAS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030,
  0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022,
  0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
]);

/** Returns true when every Unicode code point can be rendered by PDFKit's built-in WinAnsi Helvetica fonts. */
export function isWinAnsiRepresentable(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0);
    if (code === undefined) return false;
    const inAscii = code >= 0x20 && code <= 0x7e;
    const inLatin1 = code >= 0xa0 && code <= 0xff;
    if (!inAscii && !inLatin1 && !WIN_ANSI_EXTRAS.has(code)) return false;
  }
  return true;
}

const santiagoParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Santiago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Formats a timestamp deterministically in America/Santiago as DD-MM-YYYY HH:mm. */
export function formatSantiagoTimestamp(date: Date): string {
  const parts = Object.fromEntries(santiagoParts.formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}`;
}

/** Normalizes a PostgreSQL decimal string by removing redundant sign on zero and trailing decimal zeros. */
export function normalizeDecimalString(raw: string): string {
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [rawWhole, rawFraction = ''] = unsigned.split('.');
  const whole = rawWhole.replace(/^0+(?=\d)/, '') || '0';
  const fraction = rawFraction.replace(/0+$/, '');
  if (whole === '0' && fraction === '') return '0';
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Formats a decimal string with Chilean thousands grouping and comma decimals without floating-point coercion. */
export function formatDecimalCl(raw: string): string {
  const normalized = normalizeDecimalString(raw);
  const negative = normalized.startsWith('-');
  const unsigned = negative ? normalized.slice(1) : normalized;
  const [whole, fraction] = unsigned.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (fraction ? `,${fraction}` : '');
  return negative ? `-${grouped}` : grouped;
}

/** Formats a CLP amount or returns "No disponible" when absent. */
export function formatClp(raw: string | null): string {
  if (raw === null) return 'No disponible';
  const negative = raw.startsWith('-');
  const formatted = formatDecimalCl(negative ? raw.slice(1) : raw);
  return `${negative ? '-' : ''}$${formatted} CLP`;
}

/** Formats hours with exact 3 decimal places for display or returns "No disponible". */
export function formatHours(raw: string | null): string {
  if (raw === null) return 'No disponible';
  const [whole, fraction = ''] = raw.split('.');
  const padded = `${fraction}000`.slice(0, 3);
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${grouped},${padded} h`;
}

export type ExcelCellSpec =
  | { kind: 'number'; value: number; numFmt: string }
  | { kind: 'text'; value: string };

/**
 * Converts a decimal string into a numeric Excel cell only when IEEE-754 float64 / OOXML 15-digit precision
 * preserves every digit identically; falls back to an exact text cell for huge amounts to prevent silent rounding.
 */
export function toExcelDecimalCell(raw: string | null, unit: 'clp' | 'hours'): ExcelCellSpec {
  if (raw === null) return { kind: 'text', value: 'No disponible' };
  const normalized = normalizeDecimalString(raw);
  const unsigned = normalized.startsWith('-') ? normalized.slice(1) : normalized;
  const [whole, fraction = ''] = unsigned.split('.');
  const significantDigits = whole === '0' ? fraction.replace(/^0+/, '') : `${whole}${fraction}`;
  const fitsSafePrecision =
    significantDigits.length <= 15 &&
    BigInt(significantDigits || '0') <= BigInt(Number.MAX_SAFE_INTEGER);
  if (fitsSafePrecision) {
    const numeric = Number(normalized);
    if (Number.isFinite(numeric) && String(numeric) === normalized) {
      const numFmt =
        unit === 'hours'
          ? '0.000'
          : fraction.length === 0
            ? '#,##0'
            : `#,##0.${'0'.repeat(fraction.length)}`;
      return { kind: 'number', value: Object.is(numeric, -0) ? 0 : numeric, numFmt };
    }
  }
  return { kind: 'text', value: normalized };
}

/** Builds the canonical D14 report view-model shared by XLSX and PDF generators. */
export function buildJobCostsReportData({ job, costs, queriedAt }: JobCostsSnapshot): JobCostsReportData {
  const safeCode = job.jobCode.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 64) || String(job.id);
  const partial = costs.realCost.partial;
  return {
    jobCode: job.jobCode,
    jobName: job.name,
    jobStatusLabel: job.status === 'finalizada' ? 'Finalizada' : 'En proceso',
    queriedAtText: formatSantiagoTimestamp(queriedAt),
    materialsAmount: costs.materials.amount,
    movementCount: costs.materials.movementCount,
    laborHours: costs.labor.status === 'available' ? costs.labor.hours : null,
    laborAmount: costs.labor.status === 'available' ? costs.labor.amount : null,
    laborContributionCount: costs.labor.status === 'available' ? costs.labor.contributions.length : 0,
    realCostAmount: partial ? costs.realCost.knownAmount : (costs.realCost.amount ?? costs.realCost.knownAmount),
    partialLabel: partial ? 'Costo parcial' : 'Completo',
    partial,
    budgetAmount: costs.budget.status === 'available' ? costs.budget.amount : null,
    estimatedMarginAmount: partial || costs.estimatedMargin.status === 'unavailable' ? null : costs.estimatedMargin.amount,
    collectedAmount: costs.collected.status === 'available' ? costs.collected.amount : null,
    safeFilenameBase: `costos-${safeCode}`,
  };
}

const EXCEL_COLUMNS: Array<{ header: string; key: string; width: number }> = [
  { header: 'Código de obra', key: 'jobCode', width: 18 },
  { header: 'Fecha de consulta', key: 'queriedAtText', width: 20 },
  { header: 'Materiales netos', key: 'materialsAmount', width: 20 },
  { header: 'Horas aprobadas vigentes', key: 'laborHours', width: 24 },
  { header: 'Mano de obra', key: 'laborAmount', width: 20 },
  { header: 'Costo real', key: 'realCostAmount', width: 20 },
  { header: 'Indicador de parcialidad', key: 'partialLabel', width: 24 },
  { header: 'Presupuesto', key: 'budgetAmount', width: 20 },
  { header: 'Margen estimado', key: 'estimatedMarginAmount', width: 20 },
  { header: 'Cobrado', key: 'collectedAmount', width: 20 },
];

@Injectable()
export class JobCostsExportService {
  /** Renders the D14 job-cost report as a binary XLSX or PDF download payload. */
  async render(snapshot: JobCostsSnapshot, format: JobCostsExportFormat) {
    const report = buildJobCostsReportData(snapshot);
    const buffer = format === 'xlsx' ? await this.renderXlsx(report) : await this.renderPdf(report);
    return {
      buffer,
      filename: `${report.safeFilenameBase}.${format}`,
      contentType:
        format === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/pdf',
    };
  }

  async renderXlsx(report: JobCostsReportData): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Omega FYAG';
    workbook.created = new Date();
    const sheet = workbook.addWorksheet('Costos de obra');
    sheet.columns = EXCEL_COLUMNS;

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.alignment = { vertical: 'middle' };

    const cellSpecs: Record<string, ExcelCellSpec> = {
      jobCode: { kind: 'text', value: report.jobCode },
      queriedAtText: { kind: 'text', value: report.queriedAtText },
      materialsAmount: toExcelDecimalCell(report.materialsAmount, 'clp'),
      laborHours: toExcelDecimalCell(report.laborHours, 'hours'),
      laborAmount: toExcelDecimalCell(report.laborAmount, 'clp'),
      realCostAmount: toExcelDecimalCell(report.realCostAmount, 'clp'),
      partialLabel: { kind: 'text', value: report.partialLabel },
      budgetAmount: toExcelDecimalCell(report.budgetAmount, 'clp'),
      estimatedMarginAmount: toExcelDecimalCell(report.estimatedMarginAmount, 'clp'),
      collectedAmount: toExcelDecimalCell(report.collectedAmount, 'clp'),
    };

    const dataRow = sheet.getRow(2);
    EXCEL_COLUMNS.forEach((column, index) => {
      const cell = dataRow.getCell(index + 1);
      const spec = cellSpecs[column.key];
      if (spec.kind === 'number') {
        cell.value = spec.value;
        cell.numFmt = spec.numFmt;
      } else {
        cell.value = spec.value;
      }
      if (column.key !== 'jobCode' && column.key !== 'queriedAtText' && column.key !== 'partialLabel') {
        cell.alignment = { horizontal: 'right' };
      }
    });
    sheet.views = [{ state: 'frozen', ySplit: 1 }];

    const rawBuffer = await workbook.xlsx.writeBuffer();
    return Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
  }

  renderPdf(report: JobCostsReportData): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 48 });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const left = 48;
      const contentWidth = doc.page.width - left * 2;
      const labelWidth = 200;
      const valueX = left + labelWidth + 12;
      const valueWidth = contentWidth - labelWidth - 12;

      const drawSection = (title: string, rows: Array<[string, string]>) => {
        doc.moveDown(0.8);
        doc.font('Helvetica-Bold').fontSize(12).fillColor('#001C38').text(title, left);
        doc.moveTo(left, doc.y + 3).lineTo(left + contentWidth, doc.y + 3).strokeColor('#D0D7DE').stroke();
        doc.moveDown(0.5);
        for (const [label, value] of rows) {
          const y = doc.y;
          doc.font('Helvetica-Bold').fontSize(10).fillColor('#1F2328').text(label, left, y, { width: labelWidth });
          const afterLabel = doc.y;
          doc.font('Helvetica').fontSize(10).fillColor('#1F2328').text(value, valueX, y, { width: valueWidth });
          doc.y = Math.max(afterLabel, doc.y) + 4;
        }
      };

      doc.font('Helvetica-Bold').fontSize(16).fillColor('#001C38').text('Omega FYAG — Reporte de costos por obra (D12)', left);
      doc.moveDown(0.3);
      const jobHeader = report.jobName && isWinAnsiRepresentable(report.jobName)
        ? `Obra: ${report.jobCode} · ${report.jobName}   |   Estado: ${report.jobStatusLabel}`
        : `Obra: ${report.jobCode}   |   Estado: ${report.jobStatusLabel}`;
      doc.font('Helvetica').fontSize(10).fillColor('#57606A').text(jobHeader, { width: contentWidth });
      doc.text(`Fecha de consulta (America/Santiago): ${report.queriedAtText}`, { width: contentWidth });

      drawSection('Resumen operativo (Materiales y Mano de obra)', [
        ['Código de obra', report.jobCode],
        ['Fecha de consulta', report.queriedAtText],
        ['Materiales netos', `${formatClp(report.materialsAmount)} (${report.movementCount} ${report.movementCount === 1 ? 'movimiento' : 'movimientos'})`],
        ['Horas aprobadas vigentes', formatHours(report.laborHours)],
        ['Mano de obra', report.laborAmount === null ? 'No disponible' : `${formatClp(report.laborAmount)} (${report.laborContributionCount} ${report.laborContributionCount === 1 ? 'hoja' : 'hojas'})`],
      ]);

      drawSection('Consolidado financiero e indicadores', [
        ['Costo real', report.partial ? `${formatClp(report.realCostAmount)} (subtotal conocido)` : formatClp(report.realCostAmount)],
        ['Indicador de parcialidad', report.partialLabel],
        ['Presupuesto', formatClp(report.budgetAmount)],
        ['Margen estimado', formatClp(report.estimatedMarginAmount)],
        ['Cobrado', formatClp(report.collectedAmount)],
      ]);

      doc.moveDown(1.2);
      doc.font('Helvetica').fontSize(9).fillColor('#57606A').text(
        'Moneda: CLP · Fuente: consulta actual de costos D12. "No disponible" indica ausencia de fuente integrada o tarifa aplicable.',
        left,
        doc.y,
        { width: contentWidth },
      );
      doc.end();
    });
  }
}
