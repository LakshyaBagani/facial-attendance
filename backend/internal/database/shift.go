package database

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/pgvector/pgvector-go"

	"present/internal/payroll"
)

// Kiosk actions. The person picks one, then scans.
const (
	ActionIn         = "in"
	ActionBreakStart = "break_start"
	ActionBreakEnd   = "break_end"
	ActionOut        = "out"
)

type Scan struct {
	Status        string     `json:"status"`
	Name          string     `json:"name,omitempty"`
	At            *time.Time `json:"at,omitempty"`
	WorkedMinutes int        `json:"workedMinutes,omitempty"`
}

type candidate struct {
	id       int64
	revision int
	score    float64
}

type shiftKey struct{ session, person int64 }

func readBreaks(ctx context.Context, tx pgx.Tx, where string, args ...any) (map[shiftKey][]payroll.Interval, error) {
	rows, err := tx.Query(ctx, "SELECT b.session_id, b.person_id, b.started_at, b.ended_at FROM breaks b "+where+
		" ORDER BY b.started_at, b.id", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	breaks := map[shiftKey][]payroll.Interval{}
	for rows.Next() {
		var key shiftKey
		var pause payroll.Interval
		if err := rows.Scan(&key.session, &key.person, &pause.Start, &pause.End); err != nil {
			return nil, err
		}
		breaks[key] = append(breaks[key], pause)
	}
	return breaks, rows.Err()
}

// Scan matches a face against the session roster and applies the chosen action to that person's shift.
func (s *Store) Scan(ctx context.Context, sessionID int64, action, model string, embedding []float32, threshold, margin float64) (Scan, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Scan{}, err
	}
	defer tx.Rollback(ctx)
	var openID int64
	err = tx.QueryRow(ctx, `SELECT id FROM sessions WHERE id = $1 AND closed_at IS NULL FOR SHARE`, sessionID).Scan(&openID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Scan{Status: "idle"}, nil
	}
	if err != nil {
		return Scan{}, err
	}

	rows, err := tx.Query(ctx, `SELECT p.id, p.enrollment_version, 1 - min(t.embedding <=> $2::text::vector) AS score
        FROM session_roster r
        JOIN people p ON p.id = r.person_id AND p.active AND p.face_enabled
        JOIN face_templates t ON t.person_id = p.id AND t.model = $3
        WHERE r.session_id = $1
        GROUP BY p.id
        ORDER BY score DESC, p.id
        LIMIT 2`, openID, pgvector.NewVector(embedding).String(), model)
	if err != nil {
		return Scan{}, err
	}
	matches, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (candidate, error) {
		var c candidate
		err := row.Scan(&c.id, &c.revision, &c.score)
		return c, err
	})
	if err != nil {
		return Scan{}, err
	}
	if len(matches) == 0 || matches[0].score < threshold ||
		(len(matches) > 1 && matches[0].score-matches[1].score < margin) {
		return Scan{Status: "unknown"}, nil
	}
	best := matches[0]
	result := Scan{}
	err = tx.QueryRow(ctx, `SELECT name FROM people
        WHERE id = $1 AND enrollment_version = $2 AND active AND face_enabled FOR SHARE`, best.id, best.revision).Scan(&result.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return Scan{Status: "unknown"}, nil
	}
	if err != nil {
		return Scan{}, err
	}

	if err := apply(ctx, tx, shiftKey{openID, best.id}, action, &result); err != nil {
		return Scan{}, err
	}
	return result, tx.Commit(ctx)
}

func apply(ctx context.Context, tx pgx.Tx, key shiftKey, action string, result *Scan) error {
	if action == ActionIn {
		var at time.Time
		err := tx.QueryRow(ctx, `INSERT INTO attendance (session_id, person_id, method, marked_at)
            VALUES ($1, $2, 'face', clock_timestamp()) ON CONFLICT (session_id, person_id) DO NOTHING
            RETURNING marked_at`, key.session, key.person).Scan(&at)
		if err == nil {
			result.Status, result.At = "marked", &at
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}

	var in time.Time
	var out, voided *time.Time
	err := tx.QueryRow(ctx, `SELECT marked_at, checked_out_at, voided_at FROM attendance
        WHERE session_id = $1 AND person_id = $2 FOR UPDATE`, key.session, key.person).Scan(&in, &out, &voided)
	if errors.Is(err, pgx.ErrNoRows) {
		result.Status = "not_checked_in"
		return nil
	}
	if err != nil {
		return err
	}
	if voided != nil {
		result.Status = "review"
		return nil
	}
	if out != nil {
		result.Status, result.At = "already_out", out
		return nil
	}
	breaks, err := readBreaks(ctx, tx, "WHERE b.session_id = $1 AND b.person_id = $2", key.session, key.person)
	if err != nil {
		return err
	}
	var pausedAt *time.Time
	for _, pause := range breaks[key] {
		if pause.End == nil {
			pausedAt = &pause.Start
		}
	}

	var at time.Time
	result.At = &at
	switch {
	case action == ActionIn && pausedAt == nil:
		result.Status, at = "already_marked", in
		return nil
	case (action == ActionIn || action == ActionBreakStart) && pausedAt != nil:
		result.Status, at = "on_break", *pausedAt
		return nil
	case action == ActionBreakEnd && pausedAt == nil:
		result.Status, at = "not_on_break", in
		return nil
	case action == ActionBreakStart:
		result.Status = "break_started"
		return tx.QueryRow(ctx, `INSERT INTO breaks (session_id, person_id, started_at)
            VALUES ($1, $2, clock_timestamp()) RETURNING started_at`, key.session, key.person).Scan(&at)
	}

	// Ending a break and checking out both close an open break, so a break that runs into check-out stays unpaid.
	err = tx.QueryRow(ctx, "SELECT clock_timestamp()").Scan(&at)
	if err != nil {
		return err
	}
	if pausedAt != nil {
		if _, err := tx.Exec(ctx, `UPDATE breaks SET ended_at = $3
            WHERE session_id = $1 AND person_id = $2 AND ended_at IS NULL`, key.session, key.person, at); err != nil {
			return err
		}
	}
	if action == ActionBreakEnd {
		result.Status = "break_ended"
		return nil
	}
	result.Status = "checked_out"
	result.WorkedMinutes, _ = payroll.Minutes(in, at, breaks[key])
	_, err = tx.Exec(ctx, `UPDATE attendance SET checked_out_at = $3, checkout_method = 'face'
        WHERE session_id = $1 AND person_id = $2`, key.session, key.person, at)
	return err
}

type Shift struct {
	CheckIn  time.Time
	CheckOut *time.Time
	Breaks   []payroll.Interval
}

func (s *Store) describe(shift Shift) string {
	clock := func(t *time.Time) string {
		if t == nil {
			return "open"
		}
		return t.In(s.zone).Format("2 Jan 15:04")
	}
	text := clock(&shift.CheckIn) + " to " + clock(shift.CheckOut)
	for _, pause := range shift.Breaks {
		text += ", break " + clock(&pause.Start) + " to " + clock(pause.End)
	}
	return text
}

// EditShift replaces a person's times in a session, or removes their attendance when shift is nil.
// The audit trail keeps the times before and after.
func (s *Store) EditShift(ctx context.Context, sessionID, personID int64, shift *Shift, reason string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var closed bool
	err = tx.QueryRow(ctx, `SELECT s.closed_at IS NOT NULL FROM session_roster r JOIN sessions s ON s.id = r.session_id
        WHERE r.session_id = $1 AND r.person_id = $2 FOR SHARE OF s`, sessionID, personID).Scan(&closed)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if shift != nil && shift.CheckOut == nil && closed {
		return ErrNoCheckout
	}

	before := ""
	var current Shift
	err = tx.QueryRow(ctx, `SELECT marked_at, checked_out_at FROM attendance
        WHERE session_id = $1 AND person_id = $2 AND voided_at IS NULL FOR UPDATE`, sessionID, personID).
		Scan(&current.CheckIn, &current.CheckOut)
	if err == nil {
		breaks, err := readBreaks(ctx, tx, "WHERE b.session_id = $1 AND b.person_id = $2", sessionID, personID)
		if err != nil {
			return err
		}
		current.Breaks = breaks[shiftKey{sessionID, personID}]
		before = s.describe(current)
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}

	action, detail := "void", before
	if shift != nil {
		after := s.describe(*shift)
		action, detail = "mark", after
		if before != "" {
			action, detail = "edit", fmt.Sprintf("%s → %s", before, after)
		}
		if before == after {
			return ErrUnchanged
		}
	} else if before == "" {
		return ErrUnchanged
	}

	if shift == nil {
		_, err = tx.Exec(ctx, `UPDATE attendance SET voided_at = clock_timestamp() WHERE session_id = $1 AND person_id = $2`,
			sessionID, personID)
	} else {
		_, err = tx.Exec(ctx, `INSERT INTO attendance AS a (session_id, person_id, method, marked_at, checked_out_at, checkout_method)
            VALUES ($1, $2, 'staff', $3, $4::timestamptz, CASE WHEN $4::timestamptz IS NULL THEN NULL ELSE 'staff' END)
            ON CONFLICT (session_id, person_id) DO UPDATE SET
                method = CASE WHEN a.voided_at IS NULL AND a.marked_at = EXCLUDED.marked_at THEN a.method ELSE 'staff' END,
                checkout_method = CASE WHEN a.voided_at IS NULL AND a.checked_out_at = EXCLUDED.checked_out_at
                    THEN a.checkout_method ELSE EXCLUDED.checkout_method END,
                marked_at = EXCLUDED.marked_at, checked_out_at = EXCLUDED.checked_out_at, voided_at = NULL`,
			sessionID, personID, shift.CheckIn, shift.CheckOut)
		if err == nil {
			_, err = tx.Exec(ctx, "DELETE FROM breaks WHERE session_id = $1 AND person_id = $2", sessionID, personID)
		}
		for i := 0; err == nil && i < len(shift.Breaks); i++ {
			_, err = tx.Exec(ctx, "INSERT INTO breaks (session_id, person_id, started_at, ended_at) VALUES ($1, $2, $3, $4)",
				sessionID, personID, shift.Breaks[i].Start, shift.Breaks[i].End)
		}
	}
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO attendance_audit (session_id, person_id, action, reason, detail)
        VALUES ($1, $2, $3, $4, $5)`, sessionID, personID, action, strings.TrimSpace(reason), detail)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Store) Role(ctx context.Context, token []byte) (string, error) {
	var role string
	err := s.pool.QueryRow(ctx, `SELECT role FROM access_sessions WHERE token_hash = $1 AND expires_at > now()`, token).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return role, err
}

func (s *Store) ExtendAccess(ctx context.Context, token []byte, expires time.Time) error {
	_, err := s.pool.Exec(ctx, `UPDATE access_sessions SET expires_at = $2 WHERE token_hash = $1`, token, expires)
	return err
}

func (s *Store) ChangeAccess(ctx context.Context, previous, next []byte, role string, expires time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `DELETE FROM access_sessions WHERE token_hash = $1 OR expires_at <= now()`, previous); err != nil {
		return err
	}
	if len(next) > 0 {
		_, err := tx.Exec(ctx, `INSERT INTO access_sessions (token_hash, role, expires_at) VALUES ($1, $2, $3)`,
			next, role, expires)
		if err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}
