package database

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"present/internal/payroll"
)

// Shift states in a month. Only complete shifts count towards hours and pay.
const (
	shiftComplete   = "complete"
	shiftInProgress = "in_progress"
	shiftMissing    = "missing_checkout"
)

type MonthShift struct {
	SessionID     int64      `json:"sessionId"`
	Session       string     `json:"session"`
	CheckIn       time.Time  `json:"checkIn"`
	CheckOut      *time.Time `json:"checkOut"`
	State         string     `json:"state"`
	AutoCheckout  bool       `json:"autoCheckout"`
	WorkedMinutes int        `json:"workedMinutes"`
	BreakMinutes  int        `json:"breakMinutes"`
}

type Day struct {
	Date          string       `json:"date"`
	WorkedMinutes int          `json:"workedMinutes"`
	BreakMinutes  int          `json:"breakMinutes"`
	Shifts        []MonthShift `json:"shifts"`
}

type Payment struct {
	ID            int64     `json:"id"`
	DaysWorked    int       `json:"daysWorked"`
	WorkedMinutes int       `json:"workedMinutes"`
	Calculated    int64     `json:"calculated"`
	Amount        int64     `json:"amount"`
	Note          string    `json:"note"`
	PaidAt        time.Time `json:"paidAt"`
}

type EmployeeMonth struct {
	Person           Person       `json:"person"`
	Days             []Day        `json:"days"`
	DaysWorked       int          `json:"daysWorked"`
	WorkedMinutes    int          `json:"workedMinutes"`
	BreakMinutes     int          `json:"breakMinutes"`
	OvertimeMinutes  int          `json:"overtimeMinutes"`
	MissingCheckouts int          `json:"missingCheckouts"`
	InProgress       int          `json:"inProgress"`
	Pay              *payroll.Pay `json:"pay"`
	Payment          *Payment     `json:"payment"`
}

type Month struct {
	Month              string           `json:"month"`
	WorkingDays        int              `json:"workingDays"`
	DefaultWorkingDays int              `json:"defaultWorkingDays"`
	Employees          []*EmployeeMonth `json:"employees"`
}

// Month reports hours and pay for active employees, and for deleted ones who worked or were paid that month.
// A shift belongs to the day it started on.
func (s *Store) Month(ctx context.Context, month time.Time) (Month, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return Month{}, err
	}
	defer tx.Rollback(ctx)
	start := time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, s.zone)
	end := start.AddDate(0, 1, 0)
	key := start.Format("2006-01-02")
	result := Month{Month: start.Format("2006-01"), DefaultWorkingDays: payroll.DefaultWorkingDays(start), Employees: []*EmployeeMonth{}}
	err = tx.QueryRow(ctx, "SELECT working_days FROM payroll_months WHERE month = $1::text::date", key).Scan(&result.WorkingDays)
	if errors.Is(err, pgx.ErrNoRows) {
		result.WorkingDays = result.DefaultWorkingDays
	} else if err != nil {
		return Month{}, err
	}

	byID := map[int64]*EmployeeMonth{}
	rows, err := tx.Query(ctx, "SELECT "+personColumns+` FROM people p WHERE active
        OR EXISTS (SELECT 1 FROM payments y WHERE y.person_id = p.id AND y.month = $3::text::date)
        OR EXISTS (SELECT 1 FROM attendance a WHERE a.person_id = p.id AND a.voided_at IS NULL AND a.marked_at >= $1 AND a.marked_at < $2)
        ORDER BY lower(name), id`, start, end, key)
	if err != nil {
		return Month{}, err
	}
	people, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Person, error) { return scanPerson(row) })
	if err != nil {
		return Month{}, err
	}
	for _, person := range people {
		employee := &EmployeeMonth{Person: person, Days: []Day{}}
		byID[person.ID] = employee
		result.Employees = append(result.Employees, employee)
	}

	breaks, err := readBreaks(ctx, tx, `JOIN attendance a ON a.session_id = b.session_id AND a.person_id = b.person_id
        WHERE a.voided_at IS NULL AND a.marked_at >= $1 AND a.marked_at < $2`, start, end)
	if err != nil {
		return Month{}, err
	}
	rows, err = tx.Query(ctx, `SELECT a.person_id, a.session_id, s.name, a.marked_at, a.checked_out_at,
            COALESCE(a.checkout_method = 'session_close', false), s.closed_at IS NULL
        FROM attendance a JOIN sessions s ON s.id = a.session_id
        WHERE a.voided_at IS NULL AND a.marked_at >= $1 AND a.marked_at < $2 ORDER BY a.marked_at`, start, end)
	if err != nil {
		return Month{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var personID int64
		var open bool
		var shift MonthShift
		if err := rows.Scan(&personID, &shift.SessionID, &shift.Session, &shift.CheckIn, &shift.CheckOut, &shift.AutoCheckout, &open); err != nil {
			return Month{}, err
		}
		byID[personID].add(shift, open, breaks[shiftKey{shift.SessionID, personID}], s.zone)
	}
	if err := rows.Err(); err != nil {
		return Month{}, err
	}

	for _, employee := range result.Employees {
		employee.total(result.WorkingDays)
	}
	rows, err = tx.Query(ctx, `SELECT person_id, id, days_worked, worked_minutes, calculated, amount, note, paid_at
        FROM payments WHERE month = $1::text::date`, key)
	if err != nil {
		return Month{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var personID int64
		var p Payment
		if err := rows.Scan(&personID, &p.ID, &p.DaysWorked, &p.WorkedMinutes, &p.Calculated, &p.Amount, &p.Note, &p.PaidAt); err != nil {
			return Month{}, err
		}
		byID[personID].Payment = &p
	}
	return result, rows.Err()
}

func (e *EmployeeMonth) add(shift MonthShift, open bool, breaks []payroll.Interval, zone *time.Location) {
	date := shift.CheckIn.In(zone).Format("2006-01-02")
	if len(e.Days) == 0 || e.Days[len(e.Days)-1].Date != date {
		e.Days = append(e.Days, Day{Date: date})
	}
	day := &e.Days[len(e.Days)-1]
	switch {
	case shift.CheckOut != nil:
		shift.State = shiftComplete
		shift.WorkedMinutes, shift.BreakMinutes = payroll.Minutes(shift.CheckIn, *shift.CheckOut, breaks)
		day.WorkedMinutes += shift.WorkedMinutes
		day.BreakMinutes += shift.BreakMinutes
	case open:
		shift.State = shiftInProgress
		e.InProgress++
	default:
		shift.State = shiftMissing
		e.MissingCheckouts++
	}
	day.Shifts = append(day.Shifts, shift)
}

func (e *EmployeeMonth) total(workingDays int) {
	worked := []int{}
	for _, day := range e.Days {
		e.WorkedMinutes += day.WorkedMinutes
		e.BreakMinutes += day.BreakMinutes
		if day.WorkedMinutes > 0 {
			e.DaysWorked++
			worked = append(worked, day.WorkedMinutes)
		}
	}
	_, e.OvertimeMinutes = payroll.Split(e.Person.MinutesPerDay, worked)
	if e.Person.PayType != "" {
		pay := payroll.Calculate(payroll.Terms{Type: e.Person.PayType, Rate: e.Person.PayRate,
			OvertimeRate: e.Person.OvertimeRate, MinutesPerDay: e.Person.MinutesPerDay}, workingDays, worked)
		e.Pay, e.OvertimeMinutes = &pay, pay.OvertimeMinutes
	}
}

func (s *Store) SetWorkingDays(ctx context.Context, month time.Time, days int) error {
	_, err := s.pool.Exec(ctx, `INSERT INTO payroll_months (month, working_days) VALUES ($1::text::date, $2)
        ON CONFLICT (month) DO UPDATE SET working_days = EXCLUDED.working_days`, month.Format("2006-01-02"), days)
	return err
}

// Pay records a payment with the figures behind it. expected is the calculated salary staff saw; if the hours
// or rate changed since then, nothing is recorded.
func (s *Store) Pay(ctx context.Context, month time.Time, personID, expected, amount int64, note string) error {
	report, err := s.Month(ctx, month)
	if err != nil {
		return err
	}
	for _, employee := range report.Employees {
		if employee.Person.ID != personID {
			continue
		}
		if employee.Pay == nil {
			return ErrNoPay
		}
		if employee.Payment != nil {
			return ErrPaid
		}
		if employee.Pay.Total != expected {
			return ErrStale
		}
		_, err := s.pool.Exec(ctx, `INSERT INTO payments (person_id, month, days_worked, worked_minutes, calculated, amount, note)
            VALUES ($1, $2::text::date, $3, $4, $5, $6, $7)`, personID, month.Format("2006-01-02"), employee.DaysWorked,
			employee.WorkedMinutes, employee.Pay.Total, amount, note)
		var dbErr *pgconn.PgError
		if errors.As(err, &dbErr) && dbErr.Code == "23505" {
			return ErrPaid
		}
		return err
	}
	return ErrNotFound
}

func (s *Store) UndoPayment(ctx context.Context, id int64) error {
	tag, err := s.pool.Exec(ctx, "DELETE FROM payments WHERE id = $1", id)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}
