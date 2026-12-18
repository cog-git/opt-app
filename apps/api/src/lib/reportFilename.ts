// Shared filename convention for generated reports (Ryan's request): the name
// of whoever/whatever the report is about, the report date, then the
// organisation — e.g. "Jane-Doe_18-12-26_Acme-Workshop.xlsx".

const UNSAFE_FILENAME_CHARS = /[\\/:*?"<>|]/g;

/** Strip filesystem-unsafe characters and collapse whitespace to hyphens. */
function sanitizeForFilename(part: string): string {
  const cleaned = part
    .trim()
    .replace(UNSAFE_FILENAME_CHARS, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'untitled';
}

/** dd-mm-yy, per Ryan's requested date format. Uses UTC fields so it matches
 *  the report's own date handling (see reportScheduler's formatDate). */
function formatDdMmYy(d: Date): string {
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const year = String(d.getUTCFullYear()).slice(-2);
  return `${day}-${month}-${year}`;
}

/**
 * Builds a generated-report filename as `<name>_<dd-mm-yy>_<organisation>.<ext>`.
 *
 * `name` identifies who the report covers — every generated report is a
 * single person's report, so this is that person's name (per Ryan's
 * request, each Excel file covers one person and is named after them).
 * `date` should be whichever date the caller already treats as *the* report
 * date (e.g. the start of a date-range report).
 */
export function buildReportFilename(name: string, date: Date, org: string, ext: string): string {
  return `${sanitizeForFilename(name)}_${formatDdMmYy(date)}_${sanitizeForFilename(org)}.${ext}`;
}
