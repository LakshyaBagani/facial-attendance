package database

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/pgvector/pgvector-go"
)

const personColumns = `id, reference, name, phone, email, job_title, COALESCE(to_char(joined_on, 'YYYY-MM-DD'), ''),
    address, emergency_contact, COALESCE(pay_type, ''), pay_rate, overtime_rate, minutes_per_day,
    active, face_enabled, enrolled_at`

func scanPerson(row pgx.Row) (Person, error) {
	var p Person
	err := row.Scan(&p.ID, &p.Reference, &p.Name, &p.Phone, &p.Email, &p.JobTitle, &p.JoinedOn,
		&p.Address, &p.EmergencyContact, &p.PayType, &p.PayRate, &p.OvertimeRate, &p.MinutesPerDay,
		&p.Active, &p.FaceEnabled, &p.EnrolledAt)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	var dbErr *pgconn.PgError
	if errors.As(err, &dbErr) && dbErr.ConstraintName == "people_reference_key" {
		err = ErrDuplicate
	}
	return p, err
}

func (d Details) values() []any {
	return []any{d.Reference, d.Name, d.Phone, d.Email, d.JobTitle, d.JoinedOn, d.Address, d.EmergencyContact,
		d.PayType, d.PayRate, d.OvertimeRate, d.MinutesPerDay}
}

func (s *Store) People(ctx context.Context) ([]Person, error) {
	rows, err := s.pool.Query(ctx, "SELECT "+personColumns+" FROM people ORDER BY active DESC, lower(name), id")
	if err != nil {
		return nil, err
	}
	people, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Person, error) { return scanPerson(row) })
	if people == nil {
		people = []Person{}
	}
	return people, err
}

// CreatePerson adds an employee, with face templates when embeddings are given.
func (s *Store) CreatePerson(ctx context.Context, details Details, model string, embeddings [][]float32) (Person, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Person{}, err
	}
	defer tx.Rollback(ctx)
	p, err := scanPerson(tx.QueryRow(ctx, `INSERT INTO people (reference, name, phone, email, job_title, joined_on, address,
            emergency_contact, pay_type, pay_rate, overtime_rate, minutes_per_day, face_enabled)
        VALUES ($1, $2, $3, $4, $5, NULLIF($6::text, '')::date, $7, $8, NULLIF($9::text, ''), $10, $11, $12, $13)
        ON CONFLICT (reference) DO NOTHING RETURNING `+personColumns, append(details.values(), len(embeddings) > 0)...))
	if errors.Is(err, ErrNotFound) {
		var active bool
		if err := tx.QueryRow(ctx, "SELECT active FROM people WHERE reference = $1", details.Reference).Scan(&active); err != nil {
			return p, err
		}
		if !active {
			return p, ErrDeleted
		}
		return p, ErrDuplicate
	}
	if err != nil {
		return p, err
	}
	if err := insertTemplates(ctx, tx, p.ID, model, embeddings); err != nil {
		return p, err
	}
	return p, tx.Commit(ctx)
}

func (s *Store) UpdatePerson(ctx context.Context, id int64, details Details) (Person, error) {
	return scanPerson(s.pool.QueryRow(ctx, `UPDATE people SET reference = $1, name = $2, phone = $3, email = $4, job_title = $5,
            joined_on = NULLIF($6::text, '')::date, address = $7, emergency_contact = $8, pay_type = NULLIF($9::text, ''),
            pay_rate = $10, overtime_rate = $11, minutes_per_day = $12
        WHERE id = $13 AND active RETURNING `+personColumns, append(details.values(), id)...))
}

// SetFace replaces a person's face templates. The new enrollment version cancels any scan matched against the old ones.
func (s *Store) SetFace(ctx context.Context, id int64, model string, embeddings [][]float32) (Person, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Person{}, err
	}
	defer tx.Rollback(ctx)
	p, err := scanPerson(tx.QueryRow(ctx, `UPDATE people SET face_enabled = true, enrolled_at = now(),
        enrollment_version = enrollment_version + 1 WHERE id = $1 AND active RETURNING `+personColumns, id))
	if err != nil {
		return p, err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM face_templates WHERE person_id = $1", id); err != nil {
		return p, err
	}
	if err := insertTemplates(ctx, tx, id, model, embeddings); err != nil {
		return p, err
	}
	return p, tx.Commit(ctx)
}

func insertTemplates(ctx context.Context, tx pgx.Tx, id int64, model string, embeddings [][]float32) error {
	for i, embedding := range embeddings {
		_, err := tx.Exec(ctx, `INSERT INTO face_templates (person_id, sample, model, embedding)
            VALUES ($1, $2, $3, $4::text::vector)`, id, i+1, model, pgvector.NewVector(embedding).String())
		if err != nil {
			return err
		}
	}
	return nil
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

// DeletePerson erases someone with no history. Anyone who was ever on a roster keeps their record, marked inactive,
// because past hours and payments depend on it. Face templates go either way.
func (s *Store) DeletePerson(ctx context.Context, id int64) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// The row lock waits for scans that matched this person and blocks new ones.
	tag, err := tx.Exec(ctx, `UPDATE people SET active = false, face_enabled = false,
        enrollment_version = enrollment_version + 1 WHERE id = $1 AND active`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	var onShift bool
	err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM attendance a JOIN sessions s ON s.id = a.session_id
        WHERE a.person_id = $1 AND s.closed_at IS NULL AND a.voided_at IS NULL AND a.checked_out_at IS NULL)`, id).Scan(&onShift)
	if err != nil {
		return err
	}
	if onShift {
		return ErrOnShift
	}
	for _, query := range []string{
		"DELETE FROM face_templates WHERE person_id = $1",
		`DELETE FROM session_roster r USING sessions s WHERE r.person_id = $1 AND s.id = r.session_id AND s.closed_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.session_id = r.session_id AND a.person_id = r.person_id)`,
		`DELETE FROM people p WHERE p.id = $1 AND NOT EXISTS (SELECT 1 FROM session_roster r WHERE r.person_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM payments y WHERE y.person_id = p.id)`,
	} {
		if _, err := tx.Exec(ctx, query, id); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *Store) RestorePerson(ctx context.Context, id int64) (Person, error) {
	return scanPerson(s.pool.QueryRow(ctx, "UPDATE people SET active = true WHERE id = $1 AND NOT active RETURNING "+personColumns, id))
}
