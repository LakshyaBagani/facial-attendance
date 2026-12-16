CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS people (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reference text UNIQUE NOT NULL,
    name text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    face_enabled boolean NOT NULL DEFAULT false,
    enrollment_version integer NOT NULL DEFAULT 1,
    enrolled_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS face_templates (
    person_id bigint NOT NULL REFERENCES people(id),
    sample smallint NOT NULL CHECK (sample BETWEEN 1 AND 3),
    model text NOT NULL,
    embedding vector(128) NOT NULL,
    PRIMARY KEY (person_id, sample)
);
ALTER TABLE people ADD COLUMN IF NOT EXISTS face_enabled boolean;
UPDATE people p SET face_enabled = EXISTS (SELECT 1 FROM face_templates t WHERE t.person_id = p.id)
    WHERE p.face_enabled IS NULL;
ALTER TABLE people ALTER COLUMN face_enabled SET DEFAULT false;
ALTER TABLE people ALTER COLUMN face_enabled SET NOT NULL;

CREATE TABLE IF NOT EXISTS sessions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    started_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_session ON sessions ((true)) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS session_roster (
    session_id bigint NOT NULL REFERENCES sessions(id),
    person_id bigint NOT NULL REFERENCES people(id),
    PRIMARY KEY (session_id, person_id)
);
CREATE TABLE IF NOT EXISTS attendance (
    session_id bigint NOT NULL,
    person_id bigint NOT NULL,
    marked_at timestamptz NOT NULL DEFAULT now(),
    method text NOT NULL CHECK (method IN ('face', 'staff')),
    voided_at timestamptz,
    PRIMARY KEY (session_id, person_id),
    FOREIGN KEY (session_id, person_id) REFERENCES session_roster(session_id, person_id)
);
CREATE TABLE IF NOT EXISTS attendance_audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id bigint NOT NULL,
    person_id bigint NOT NULL,
    action text NOT NULL CHECK (action IN ('mark', 'void')),
    reason text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (session_id, person_id) REFERENCES attendance(session_id, person_id)
);
CREATE INDEX IF NOT EXISTS attendance_audit_session ON attendance_audit (session_id, id DESC);

CREATE TABLE IF NOT EXISTS access_sessions (
    token_hash bytea PRIMARY KEY,
    role text NOT NULL CHECK (role IN ('staff', 'kiosk')),
    expires_at timestamptz NOT NULL
);

-- Employee details and pay. Money is in minor units (paise for INR).
ALTER TABLE people ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN IF NOT EXISTS email text NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN IF NOT EXISTS job_title text NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN IF NOT EXISTS joined_on date;
ALTER TABLE people ADD COLUMN IF NOT EXISTS address text NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN IF NOT EXISTS emergency_contact text NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN IF NOT EXISTS pay_type text CHECK (pay_type IN ('hourly', 'daily', 'monthly'));
ALTER TABLE people ADD COLUMN IF NOT EXISTS pay_rate bigint NOT NULL DEFAULT 0 CHECK (pay_rate >= 0);
ALTER TABLE people ADD COLUMN IF NOT EXISTS overtime_rate bigint NOT NULL DEFAULT 0 CHECK (overtime_rate >= 0);
ALTER TABLE people ADD COLUMN IF NOT EXISTS minutes_per_day integer NOT NULL DEFAULT 480 CHECK (minutes_per_day BETWEEN 60 AND 1440);

-- Check-outs and breaks. A closed session with no checked_out_at has unknown hours.
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS checked_out_at timestamptz CHECK (checked_out_at >= marked_at);
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS checkout_method text CHECK (checkout_method IN ('face', 'staff', 'session_close'));
CREATE INDEX IF NOT EXISTS attendance_marked_at ON attendance (marked_at);
CREATE TABLE IF NOT EXISTS breaks (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id bigint NOT NULL,
    person_id bigint NOT NULL,
    started_at timestamptz NOT NULL,
    ended_at timestamptz CHECK (ended_at >= started_at),
    FOREIGN KEY (session_id, person_id) REFERENCES attendance(session_id, person_id)
);
CREATE INDEX IF NOT EXISTS breaks_attendance ON breaks (session_id, person_id, started_at);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_break ON breaks (session_id, person_id) WHERE ended_at IS NULL;

ALTER TABLE attendance_audit ADD COLUMN IF NOT EXISTS detail text NOT NULL DEFAULT '';
ALTER TABLE attendance_audit DROP CONSTRAINT IF EXISTS attendance_audit_action_check;
ALTER TABLE attendance_audit ADD CONSTRAINT attendance_audit_action_check CHECK (action IN ('mark', 'void', 'edit'));

CREATE TABLE IF NOT EXISTS payroll_months (
    month date PRIMARY KEY,
    working_days integer NOT NULL CHECK (working_days BETWEEN 1 AND 31)
);
-- A payment keeps the figures it was based on, so later edits cannot rewrite what was paid.
CREATE TABLE IF NOT EXISTS payments (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    person_id bigint NOT NULL REFERENCES people(id),
    month date NOT NULL,
    days_worked integer NOT NULL,
    worked_minutes integer NOT NULL,
    calculated bigint NOT NULL,
    amount bigint NOT NULL CHECK (amount >= 0),
    note text NOT NULL DEFAULT '',
    paid_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (person_id, month)
);
