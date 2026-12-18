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

function sanitizeSheetName(name: string): string {
  const base = name.replace(INVALID_SHEET_CHARS, ' ').trim() || 'Sheet';
  return base.slice(0, MAX_SHEET_NAME);
}

/** One person's timesheet workbook: a single "Timesheet" sheet listing their
 *  clock-in/out rows with hours elapsed. */
async function buildOnePersonWorkbook(displayName: string, rows: ClockedTimeEntry[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sanitizeSheetName(displayName) || 'Timesheet');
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

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

export interface PersonTimesheetWorkbook {
  displayName: string;
  buffer: Buffer;
}

/**
 * One standalone workbook per person (per Ryan's request: each Excel report
 * must be for a single person, with that person's name leading the
 * filename), rather than one workbook with a worksheet per person. Rows are
 * grouped by displayName — callers pass entries already ordered by person
 * then clock-in time (see listTimeEntriesClockedInBetween).
 *
 * Returns one entry per distinct person who clocked in; empty if nobody did.
 */
export async function buildTimesheetWorkbooks(entries: ClockedTimeEntry[]): Promise<PersonTimesheetWorkbook[]> {
  const byPerson = new Map<string, ClockedTimeEntry[]>();
  for (const entry of entries) {
    const list = byPerson.get(entry.displayName) ?? [];
    list.push(entry);
    byPerson.set(entry.displayName, list);
  }

  const workbooks: PersonTimesheetWorkbook[] = [];
  for (const [displayName, rows] of byPerson) {
    workbooks.push({ displayName, buffer: await buildOnePersonWorkbook(displayName, rows) });
  }
  return workbooks;
}
