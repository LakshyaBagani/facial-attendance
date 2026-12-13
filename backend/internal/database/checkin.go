package database

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/pgvector/pgvector-go"
)

type candidate struct {
	id       int64
	revision int
	score    float64
}

func (s *Store) CheckIn(ctx context.Context, sessionID int64, model string, embedding []float32, threshold, margin float64) (Scan, error) {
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
	result := Scan{Status: "marked"}
	err = tx.QueryRow(ctx, `SELECT name FROM people
        WHERE id = $1 AND enrollment_version = $2 AND active AND face_enabled FOR SHARE`, best.id, best.revision).Scan(&result.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return Scan{Status: "unknown"}, nil
	}
	if err != nil {
		return Scan{}, err
	}

	var markedAt time.Time
	err = tx.QueryRow(ctx, `INSERT INTO attendance (session_id, person_id, method)
        VALUES ($1, $2, 'face') ON CONFLICT (session_id, person_id) DO NOTHING
        RETURNING marked_at`, openID, best.id).Scan(&markedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		var voidedAt *time.Time
		err = tx.QueryRow(ctx, `SELECT marked_at, voided_at FROM attendance
            WHERE session_id = $1 AND person_id = $2`, openID, best.id).Scan(&markedAt, &voidedAt)
		if err != nil {
			return Scan{}, err
		}
		if voidedAt != nil {
			return Scan{Status: "review"}, nil
		}
		result.Status = "already_marked"
	} else if err != nil {
		return Scan{}, err
	}
	result.MarkedAt = &markedAt
	return result, tx.Commit(ctx)
}

func (s *Store) Role(ctx context.Context, token []byte) (string, error) {
	var role string
	err := s.pool.QueryRow(ctx, `SELECT role FROM access_sessions WHERE token_hash = $1 AND expires_at > now()`, token).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return role, err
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
