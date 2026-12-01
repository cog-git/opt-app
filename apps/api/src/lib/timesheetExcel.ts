import ExcelJS from 'exceljs';
import type { ClockedTimeEntry } from '../repos/timeEntries.js';

const DATE_FMT = 'dd/mm/yyyy hh:mm';
const HOURS_FMT = '0.00';
const MAX_SHEET_NAME = 31;
const INVALID_SHEET_CHARS = /[:\\/?*[\]]/g;

function hoursBetween(clockIn: string, clockOut: string): number {
  const ms = new Date(clockOut).getTime() - new Date(clockIn).getTime();
  return Math.max(0, ms / 3_600_000);
}

function sanitizeSheetName(name: string, used: Set<string>): string {
  let base = name.replace(INVALID_SHEET_CHARS, ' ').trim() || 'Sheet';
  base = base.slice(0, MAX_SHEET_NAME);
  let candidate = base;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${n})`;
    candidate = base.slice(0, MAX_SHEET_NAME - suffix.length) + suffix;
    n += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/**
 * One worksheet per person, columns: clocked in, clocked out, hours elapsed.
 * Rows are grouped by displayName — callers pass entries already ordered by
 * person then clock-in time (see listTimeEntriesClockedInBetween).
 */
export async function buildTimesheetWorkbook(entries: ClockedTimeEntry[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const usedNames = new Set<string>();

  const byPerson = new Map<string, ClockedTimeEntry[]>();
  for (const entry of entries) {
    const list = byPerson.get(entry.displayName) ?? [];
    list.push(entry);
    byPerson.set(entry.displayName, list);
  }

  if (byPerson.size === 0) {
    workbook.addWorksheet(sanitizeSheetName('No clock-ins', usedNames));
  }

  for (const [displayName, rows] of byPerson) {
    const sheet = workbook.addWorksheet(sanitizeSheetName(displayName, usedNames));
    const header = sheet.addRow(['Clocked in', 'Clocked out', 'Hours']);
    header.font = { bold: true };
    sheet.columns = [{ width: 20 }, { width: 20 }, { width: 10 }];

    for (const entry of rows) {
      const row = sheet.addRow([
        new Date(entry.clockIn),
        new Date(entry.clockOut),
        hoursBetween(entry.clockIn, entry.clockOut),
      ]);
      row.getCell(1).numFmt = DATE_FMT;
      row.getCell(2).numFmt = DATE_FMT;
      row.getCell(3).numFmt = HOURS_FMT;
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
