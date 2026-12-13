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
	"github.com/pgvector/pgvector-go"
)

//go:embed schema.sql
var schema string

var (
	ErrNotFound    = errors.New("record not found")
	ErrDuplicate   = errors.New("reference already enrolled")
	ErrSessionOpen = errors.New("a session is already open")
	ErrRoster      = errors.New("select active people for the roster")
	ErrUnchanged   = errors.New("attendance already has this status")
)

type Store struct {
	pool *pgxpool.Pool
}

type Person struct {
	ID          int64     `json:"id"`
	Reference   string    `json:"reference"`
	Name        string    `json:"name"`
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
	PersonID  int64      `json:"personId"`
	Reference string     `json:"reference"`
	Name      string     `json:"name"`
	MarkedAt  *time.Time `json:"markedAt"`
	Method    *string    `json:"method"`
}

type AuditRow struct {
	Name       string    `json:"name"`
	Action     string    `json:"action"`
	Reason     string    `json:"reason"`
	RecordedAt time.Time `json:"recordedAt"`
}

type Report struct {
	Session Session         `json:"session"`
	Rows    []AttendanceRow `json:"rows"`
	Audit   []AuditRow      `json:"audit"`
}

type Scan struct {
	Status   string     `json:"status"`
	Name     string     `json:"name,omitempty"`
	MarkedAt *time.Time `json:"markedAt,omitempty"`
}

func Open(ctx context.Context, url string) (*Store, error) {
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
	return &Store{pool: pool}, nil
}

func (s *Store) Close()                         { s.pool.Close() }
func (s *Store) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

func (s *Store) People(ctx context.Context) ([]Person, error) {
	rows, err := s.pool.Query(ctx, `SELECT id, reference, name, active, face_enabled, enrolled_at
        FROM people ORDER BY active DESC, lower(name), id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	people := []Person{}
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.ID, &p.Reference, &p.Name, &p.Active, &p.FaceEnabled, &p.EnrolledAt); err != nil {
			return nil, err
		}
		people = append(people, p)
	}
	return people, rows.Err()
}

func (s *Store) Enroll(ctx context.Context, name, reference, model string, embeddings [][]float32) (Person, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Person{}, err
	}
	defer tx.Rollback(ctx)

	var p Person
	err = tx.QueryRow(ctx, `INSERT INTO people (name, reference, face_enabled) VALUES ($1, $2, true)
        ON CONFLICT (reference) DO UPDATE
        SET name = EXCLUDED.name, active = true, face_enabled = true, enrolled_at = now(),
            enrollment_version = people.enrollment_version + 1
        WHERE NOT people.active OR NOT people.face_enabled
        RETURNING id, reference, name, active, enrolled_at`, name, reference).
		Scan(&p.ID, &p.Reference, &p.Name, &p.Active, &p.EnrolledAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, ErrDuplicate
	}
	if err != nil {
		return p, err
	}
	for i, embedding := range embeddings {
		_, err := tx.Exec(ctx, `INSERT INTO face_templates (person_id, sample, model, embedding)
            VALUES ($1, $2, $3, $4::text::vector)`, p.ID, i+1, model, pgvector.NewVector(embedding).String())
		if err != nil {
			return p, err
		}
	}
	p.FaceEnabled = true
	return p, tx.Commit(ctx)
}

func (s *Store) AddPerson(ctx context.Context, name, reference string) (Person, error) {
	var p Person
	err := s.pool.QueryRow(ctx, `INSERT INTO people (name, reference) VALUES ($1, $2)
		ON CONFLICT (reference) DO UPDATE
		SET name = EXCLUDED.name, active = true, enrolled_at = now(), enrollment_version = people.enrollment_version + 1
		WHERE NOT people.active
		RETURNING id, reference, name, active, enrolled_at`, name, reference).
		Scan(&p.ID, &p.Reference, &p.Name, &p.Active, &p.EnrolledAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, ErrDuplicate
	}
	return p, err
}

func (s *Store) Unenroll(ctx context.Context, id int64) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `UPDATE people SET face_enabled = false, enrollment_version = enrollment_version + 1
		WHERE id = $1 AND active AND face_enabled`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	if _, err := tx.Exec(ctx, "DELETE FROM face_templates WHERE person_id = $1", id); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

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

func (s *Store) CloseSession(ctx context.Context, id int64) error {
	tag, err := s.pool.Exec(ctx, "UPDATE sessions SET closed_at = clock_timestamp() WHERE id = $1 AND closed_at IS NULL", id)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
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
	rows, err := tx.Query(ctx, `SELECT p.id, p.reference, p.name, a.marked_at, a.method
        FROM session_roster r JOIN people p ON p.id = r.person_id
        LEFT JOIN attendance a ON a.session_id = r.session_id AND a.person_id = r.person_id AND a.voided_at IS NULL
        WHERE r.session_id = $1 ORDER BY a.marked_at DESC NULLS LAST, lower(p.name), p.id`, id)
	if err != nil {
		return Report{}, err
	}
	for rows.Next() {
		var row AttendanceRow
		if err := rows.Scan(&row.PersonID, &row.Reference, &row.Name, &row.MarkedAt, &row.Method); err != nil {
			rows.Close()
			return Report{}, err
		}
		report.Rows = append(report.Rows, row)
	}
	if err := rows.Err(); err != nil {
		return Report{}, err
	}

	audit, err := tx.Query(ctx, `SELECT p.name, a.action, a.reason, a.recorded_at
        FROM attendance_audit a JOIN people p ON p.id = a.person_id
        WHERE a.session_id = $1 ORDER BY a.id DESC`, id)
	if err != nil {
		return Report{}, err
	}
	for audit.Next() {
		var row AuditRow
		if err := audit.Scan(&row.Name, &row.Action, &row.Reason, &row.RecordedAt); err != nil {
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

func (s *Store) Correct(ctx context.Context, sessionID, personID int64, present bool, reason string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var member int64
	err = tx.QueryRow(ctx, `SELECT person_id FROM session_roster WHERE session_id = $1 AND person_id = $2`,
		sessionID, personID).Scan(&member)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	var tag pgconn.CommandTag
	action := "void"
	if present {
		action = "mark"
		tag, err = tx.Exec(ctx, `INSERT INTO attendance (session_id, person_id, method)
            VALUES ($1, $2, 'staff') ON CONFLICT (session_id, person_id) DO UPDATE
            SET marked_at = clock_timestamp(), method = 'staff', voided_at = NULL
            WHERE attendance.voided_at IS NOT NULL`, sessionID, personID)
	} else {
		tag, err = tx.Exec(ctx, `UPDATE attendance SET voided_at = clock_timestamp()
            WHERE session_id = $1 AND person_id = $2 AND voided_at IS NULL`, sessionID, personID)
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrUnchanged
	}
	_, err = tx.Exec(ctx, `INSERT INTO attendance_audit (session_id, person_id, action, reason)
        VALUES ($1, $2, $3, $4)`, sessionID, personID, action, reason)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}
