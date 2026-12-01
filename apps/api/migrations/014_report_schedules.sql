-- Report schedules — recurring or one-off Excel timesheet reports, emailed
-- to selected recipients. Each schedule defines a recurrence, a lookback
-- window (days of clock-in history to include), and a recipient list; a
-- background poller runs due schedules and advances next_run_at.

CREATE TYPE report_recurrence AS ENUM ('once', 'weekly', 'fortnightly', 'monthly');

CREATE TABLE report_schedules (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  recurrence       report_recurrence NOT NULL,
  lookback_days    integer NOT NULL,
  -- JSON array of recipient email address strings.
  recipient_emails jsonb NOT NULL DEFAULT '[]'::jsonb,
  next_run_at      timestamptz NOT NULL,
  last_run_at      timestamptz,
  active           boolean NOT NULL DEFAULT true,
  archived_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_report_schedules_tenant ON report_schedules(tenant_id) WHERE archived_at IS NULL;
CREATE INDEX idx_report_schedules_due ON report_schedules(next_run_at) WHERE active = true AND archived_at IS NULL;
