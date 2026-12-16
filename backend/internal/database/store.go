package database

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"present/internal/payroll"
)

//go:embed schema.sql
var schema string

var (
	ErrNotFound    = errors.New("record not found")
	ErrDuplicate   = errors.New("reference already enrolled")
	ErrSessionOpen = errors.New("a session is already open")
	ErrRoster      = errors.New("select active people for the roster")
	ErrUnchanged   = errors.New("attendance already has this status")
	ErrDeleted     = errors.New("reference belongs to a deleted person")
	ErrOnShift     = errors.New("person is checked in to the open session")
	ErrNoCheckout  = errors.New("a closed session needs a check-out time")
	ErrPaid        = errors.New("a payment is recorded for this month")
	ErrStale       = errors.New("the calculated salary changed")
	ErrNoPay       = errors.New("person has no salary details")
)

type Store struct {
	pool *pgxpool.Pool
	zone *time.Location
}

// Details are the employee fields staff can edit. PayType is empty until a salary is set.
type Details struct {
	Reference        string `json:"reference"`
	Name             string `json:"name"`
	Phone            string `json:"phone"`
	Email            string `json:"email"`
	JobTitle         string `json:"jobTitle"`
	JoinedOn         string `json:"joinedOn"`
	Address          string `json:"address"`
	EmergencyContact string `json:"emergencyContact"`
	PayType          string `json:"payType"`
	PayRate          int64  `json:"payRate"`
	OvertimeRate     int64  `json:"overtimeRate"`
	MinutesPerDay    int    `json:"minutesPerDay"`
}

type Person struct {
	ID int64 `json:"id"`
	Details
	Active      bool      `json:"active"`
	FaceEnabled bool      `json:"faceEnabled"`
	EnrolledAt  time.Time `json:"enrolledAt"`
}

type Session struct {
	ID        int64      `json:"id"`
	Name      string     `json:"name"`
	StartedAt time.Time  `json:"startedAt"`
	ClosedAt  *time.Time `json:"closedAt"`
	Expected  int        `json:"expected"`
	Present   int        `json:"present"`
}

type AttendanceRow struct {
	PersonID       int64              `json:"personId"`
	Reference      string             `json:"reference"`
	Name           string             `json:"name"`
	MarkedAt       *time.Time         `json:"markedAt"`
	Method         *string            `json:"method"`
	CheckedOutAt   *time.Time         `json:"checkedOutAt"`
	CheckoutMethod *string            `json:"checkoutMethod"`
	Breaks         []payroll.Interval `json:"breaks"`
	WorkedMinutes  int                `json:"workedMinutes"`
	BreakMinutes   int                `json:"breakMinutes"`
}

type AuditRow struct {
	Name       string    `json:"name"`
	Action     string    `json:"action"`
	Reason     string    `json:"reason"`
	Detail     string    `json:"detail"`
	RecordedAt time.Time `json:"recordedAt"`
}

type Report struct {
	Session Session         `json:"session"`
	Rows    []AttendanceRow `json:"rows"`
	Audit   []AuditRow      `json:"audit"`
}

// Open connects and applies the schema. zone decides which calendar day and month a shift belongs to.
func Open(ctx context.Context, url string, zone *time.Location) (*Store, error) {
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parse database config: %w", err)
	}
	config.MaxConns = 8
	config.MinConns = 2
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, err
	}

	tx, err := pool.Begin(ctx)
	if err == nil {
		defer tx.Rollback(context.Background())
		_, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(632081193)")
		if err == nil {
			_, err = tx.Exec(ctx, schema)
		}
		if err == nil {
			err = tx.Commit(ctx)
		}
	}
	if err != nil {
		pool.Close()
		return nil, fmt.Errorf("initialize schema (PostgreSQL needs pgvector): %w", err)
	}
	return &Store{pool: pool, zone: zone}, nil
}

func (s *Store) Close()                         { s.pool.Close() }
func (s *Store) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

const sessionSummary = `SELECT s.id, s.name, s.started_at, s.closed_at,
    (SELECT count(*) FROM session_roster r WHERE r.session_id = s.id),
    (SELECT count(*) FROM attendance a WHERE a.session_id = s.id AND a.voided_at IS NULL)
    FROM sessions s `

func scanSession(row pgx.Row) (Session, error) {
	var session Session
	err := row.Scan(&session.ID, &session.Name, &session.StartedAt, &session.ClosedAt, &session.Expected, &session.Present)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return session, err
}

func (s *Store) Sessions(ctx context.Context) ([]Session, error) {
	rows, err := s.pool.Query(ctx, sessionSummary+"ORDER BY s.id DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sessions := []Session{}
	for rows.Next() {
		session, err := scanSession(rows)
		if err != nil {
			return nil, err
		}
		sessions = append(sessions, session)
	}
	return sessions, rows.Err()
}

func (s *Store) CreateSession(ctx context.Context, name string, ids []int64) (Session, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Session{}, err
	}
	defer tx.Rollback(ctx)
	var session Session
	err = tx.QueryRow(ctx, `INSERT INTO sessions (name) VALUES ($1) RETURNING id, name, started_at`, name).
		Scan(&session.ID, &session.Name, &session.StartedAt)
	var dbErr *pgconn.PgError
	if errors.As(err, &dbErr) && dbErr.ConstraintName == "one_open_session" {
		return session, ErrSessionOpen
	}
	if err != nil {
		return session, err
	}
	tag, err := tx.Exec(ctx, `INSERT INTO session_roster (session_id, person_id)
        SELECT $1, id FROM people WHERE id = ANY($2) AND active ORDER BY id FOR SHARE`, session.ID, ids)
	if err != nil {
		return session, err
	}
	if tag.RowsAffected() != int64(len(ids)) {
		return session, ErrRoster
	}
	session.Expected = len(ids)
	return session, tx.Commit(ctx)
}

// CloseSession ends the session and checks out everyone still in at the given time, or at their last scan if that is later.
func (s *Store) CloseSession(ctx context.Context, id int64, checkout time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// Scans hold a share lock on the session, so this waits for any in progress.
	tag, err := tx.Exec(ctx, "UPDATE sessions SET closed_at = clock_timestamp() WHERE id = $1 AND closed_at IS NULL", id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	_, err = tx.Exec(ctx, `UPDATE attendance a SET checkout_method = 'session_close',
        checked_out_at = GREATEST($2, a.marked_at, (SELECT max(GREATEST(b.started_at, b.ended_at)) FROM breaks b
            WHERE b.session_id = a.session_id AND b.person_id = a.person_id))
        WHERE a.session_id = $1 AND a.voided_at IS NULL AND a.checked_out_at IS NULL`, id, checkout)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE breaks b SET ended_at = a.checked_out_at FROM attendance a
        WHERE b.session_id = $1 AND b.ended_at IS NULL AND a.session_id = b.session_id
        AND a.person_id = b.person_id AND a.checked_out_at IS NOT NULL`, id)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// DeleteSession removes a closed session with its attendance. Sessions that a recorded payment relies on stay.
func (s *Store) DeleteSession(ctx context.Context, id int64) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var closed, paid bool
	err = tx.QueryRow(ctx, `SELECT s.closed_at IS NOT NULL, EXISTS (
            SELECT 1 FROM attendance a JOIN payments p ON p.person_id = a.person_id
                AND p.month = date_trunc('month', a.marked_at AT TIME ZONE $2)::date
            WHERE a.session_id = s.id AND a.voided_at IS NULL)
        FROM sessions s WHERE s.id = $1 FOR UPDATE OF s`, id, s.zone.String()).Scan(&closed, &paid)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return ErrNotFound
	case err != nil:
		return err
	case !closed:
		return ErrSessionOpen
	case paid:
		return ErrPaid
	}
	for _, table := range []string{"attendance_audit", "breaks", "attendance", "session_roster"} {
		if _, err := tx.Exec(ctx, "DELETE FROM "+table+" WHERE session_id = $1", id); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, "DELETE FROM sessions WHERE id = $1", id); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Store) OpenSession(ctx context.Context) (*Session, error) {
	session, err := scanSession(s.pool.QueryRow(ctx, sessionSummary+"WHERE s.closed_at IS NULL"))
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	return &session, err
}

func (s *Store) Report(ctx context.Context, id int64) (Report, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return Report{}, err
	}
	defer tx.Rollback(ctx)
	session, err := scanSession(tx.QueryRow(ctx, sessionSummary+"WHERE s.id = $1", id))
	if err != nil {
		return Report{}, err
	}
	report := Report{Session: session, Rows: []AttendanceRow{}, Audit: []AuditRow{}}
	breaks, err := readBreaks(ctx, tx, "WHERE b.session_id = $1", id)
	if err != nil {
		return Report{}, err
	}
	now := time.Now()
	rows, err := tx.Query(ctx, `SELECT p.id, p.reference, p.name, a.marked_at, a.method, a.checked_out_at, a.checkout_method
        FROM session_roster r JOIN people p ON p.id = r.person_id
        LEFT JOIN attendance a ON a.session_id = r.session_id AND a.person_id = r.person_id AND a.voided_at IS NULL
        WHERE r.session_id = $1 ORDER BY a.marked_at DESC NULLS LAST, lower(p.name), p.id`, id)
	if err != nil {
		return Report{}, err
	}
	for rows.Next() {
		var row AttendanceRow
		if err := rows.Scan(&row.PersonID, &row.Reference, &row.Name, &row.MarkedAt, &row.Method,
			&row.CheckedOutAt, &row.CheckoutMethod); err != nil {
			rows.Close()
			return Report{}, err
		}
		row.Breaks = []payroll.Interval{}
		if row.MarkedAt != nil {
			row.Breaks = append(row.Breaks, breaks[shiftKey{id, row.PersonID}]...)
			if row.CheckedOutAt != nil {
				row.WorkedMinutes, row.BreakMinutes = payroll.Minutes(*row.MarkedAt, *row.CheckedOutAt, row.Breaks)
			} else if session.ClosedAt == nil {
				row.WorkedMinutes, row.BreakMinutes = payroll.Minutes(*row.MarkedAt, now, row.Breaks)
			}
		}
		report.Rows = append(report.Rows, row)
	}
	if err := rows.Err(); err != nil {
		return Report{}, err
	}

	audit, err := tx.Query(ctx, `SELECT p.name, a.action, a.reason, a.detail, a.recorded_at
        FROM attendance_audit a JOIN people p ON p.id = a.person_id
        WHERE a.session_id = $1 ORDER BY a.id DESC`, id)
	if err != nil {
		return Report{}, err
	}
	for audit.Next() {
		var row AuditRow
		if err := audit.Scan(&row.Name, &row.Action, &row.Reason, &row.Detail, &row.RecordedAt); err != nil {
			audit.Close()
			return Report{}, err
		}
		report.Audit = append(report.Audit, row)
	}
	if err := audit.Err(); err != nil {
		return Report{}, err
	}
	return report, tx.Commit(ctx)
}
