package server

import (
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"present/internal/database"
	"present/internal/payroll"
)

// moment parses an exact timestamp, or a date and time on the business clock as a form sends it.
func (s *Server) moment(value string) (time.Time, error) {
	if at, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return at, nil
	}
	return time.ParseInLocation("2006-01-02T15:04", value, s.config.Zone)
}

func (s *Server) closeSession(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var input struct{ CheckOut string }
	if !bodyJSON(w, r, 4096, &input) {
		return
	}
	checkout := time.Now()
	if input.CheckOut != "" {
		var err error
		if checkout, err = s.moment(input.CheckOut); err != nil || checkout.After(time.Now()) {
			fail(w, http.StatusBadRequest, "Enter a check-out time that is not in the future.")
			return
		}
	}
	err := s.db.CloseSession(r.Context(), id, checkout)
	if errors.Is(err, database.ErrNotFound) {
		fail(w, http.StatusNotFound, "This session is no longer open.")
	} else if err != nil {
		internal(w, err)
	} else {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) deleteSession(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	err := s.db.DeleteSession(r.Context(), id)
	switch {
	case errors.Is(err, database.ErrNotFound):
		fail(w, http.StatusNotFound, "Session could not be found.")
	case errors.Is(err, database.ErrSessionOpen):
		fail(w, http.StatusConflict, "Close this session before deleting it.")
	case errors.Is(err, database.ErrPaid):
		fail(w, http.StatusConflict, "A salary payment uses the hours in this session. Undo that payment before deleting it.")
	case err != nil:
		internal(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

type shiftInput struct {
	Present  bool
	CheckIn  string
	CheckOut string
	Breaks   []struct{ Start, End string }
	Reason   string
}

// shift checks that the times describe a possible shift and returns a message when they do not.
func (s *Server) shift(input shiftInput) (*database.Shift, string) {
	latest := time.Now().Add(time.Minute)
	in, err := s.moment(input.CheckIn)
	if err != nil {
		return nil, "Enter a check-in time."
	}
	if in.After(latest) {
		return nil, "Times can't be in the future."
	}
	shift := &database.Shift{CheckIn: in}
	end := latest
	if input.CheckOut != "" {
		out, err := s.moment(input.CheckOut)
		if err != nil {
			return nil, "Enter a valid check-out time."
		}
		if out.After(latest) {
			return nil, "Times can't be in the future."
		}
		if !out.After(in) {
			return nil, "Check-out must be after check-in."
		}
		if out.Sub(in) > 24*time.Hour {
			return nil, "A shift can't be longer than 24 hours. Check the dates."
		}
		shift.CheckOut, end = &out, out
	}
	if len(input.Breaks) > 20 {
		return nil, "A shift can have up to 20 breaks."
	}
	for _, pause := range input.Breaks {
		start, err := s.moment(pause.Start)
		if err != nil {
			return nil, "Enter a start time for each break."
		}
		interval := payroll.Interval{Start: start}
		stop := end
		if pause.End != "" {
			if stop, err = s.moment(pause.End); err != nil {
				return nil, "Enter a valid end time for each break."
			}
			interval.End = &stop
		} else if shift.CheckOut != nil {
			return nil, "Enter an end time for each break."
		}
		if start.Before(in) || stop.After(end) || stop.Before(start) {
			return nil, "Breaks must fall between check-in and check-out."
		}
		shift.Breaks = append(shift.Breaks, interval)
	}
	slices.SortFunc(shift.Breaks, func(a, b payroll.Interval) int { return a.Start.Compare(b.Start) })
	for i := 1; i < len(shift.Breaks); i++ {
		if previous := shift.Breaks[i-1].End; previous == nil || shift.Breaks[i].Start.Before(*previous) {
			return nil, "Breaks can't overlap."
		}
	}
	return shift, ""
}

func (s *Server) editShift(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	personID, ok := pathNumber(w, r, "person")
	if !ok {
		return
	}
	var input shiftInput
	if !bodyJSON(w, r, 16<<10, &input) {
		return
	}
	if !validText(strings.TrimSpace(input.Reason), 300) {
		fail(w, http.StatusBadRequest, "Enter a reason for this change.")
		return
	}
	var shift *database.Shift
	if input.Present {
		var message string
		if shift, message = s.shift(input); message != "" {
			fail(w, http.StatusBadRequest, message)
			return
		}
	}
	err := s.db.EditShift(r.Context(), id, personID, shift, input.Reason)
	switch {
	case errors.Is(err, database.ErrNotFound):
		fail(w, http.StatusNotFound, "This person is outside the session roster.")
	case errors.Is(err, database.ErrNoCheckout):
		fail(w, http.StatusBadRequest, "This session is closed, so a check-out time is required.")
	case errors.Is(err, database.ErrUnchanged):
		fail(w, http.StatusConflict, "These times are already saved.")
	case err != nil:
		internal(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// pathMonth reads a month that has started on the business clock.
func (s *Server) pathMonth(w http.ResponseWriter, r *http.Request) (time.Time, bool) {
	month, err := time.ParseInLocation("2006-01", r.PathValue("month"), s.config.Zone)
	if err != nil || month.Year() < 2000 || month.After(time.Now()) {
		fail(w, http.StatusBadRequest, "Choose this month or an earlier one.")
		return month, false
	}
	return month, true
}

func (s *Server) month(w http.ResponseWriter, r *http.Request) {
	month, ok := s.pathMonth(w, r)
	if !ok {
		return
	}
	report, err := s.db.Month(r.Context(), month)
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, 200, report)
}

func (s *Server) setWorkingDays(w http.ResponseWriter, r *http.Request) {
	month, ok := s.pathMonth(w, r)
	if !ok {
		return
	}
	var input struct{ WorkingDays int }
	if !bodyJSON(w, r, 1024, &input) {
		return
	}
	if input.WorkingDays < 1 || input.WorkingDays > month.AddDate(0, 1, -1).Day() {
		fail(w, http.StatusBadRequest, "Working days must be between 1 and the length of the month.")
		return
	}
	if err := s.db.SetWorkingDays(r.Context(), month, input.WorkingDays); err != nil {
		internal(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) pay(w http.ResponseWriter, r *http.Request) {
	month, ok := s.pathMonth(w, r)
	if !ok {
		return
	}
	var input struct {
		PersonID   int64
		Calculated int64
		Amount     int64
		Note       string
	}
	if !bodyJSON(w, r, 8192, &input) {
		return
	}
	input.Note = strings.TrimSpace(input.Note)
	if input.PersonID < 1 || input.Amount < 0 || input.Amount > 100*maxRate || utf8.RuneCountInString(input.Note) > 300 {
		fail(w, http.StatusBadRequest, "Enter the amount paid.")
		return
	}
	if input.Amount != input.Calculated && input.Note == "" {
		fail(w, http.StatusBadRequest, "Add a note explaining why the amount differs from the calculated salary.")
		return
	}
	err := s.db.Pay(r.Context(), month, input.PersonID, input.Calculated, input.Amount, input.Note)
	switch {
	case errors.Is(err, database.ErrNotFound):
		fail(w, http.StatusNotFound, "This employee could not be found.")
	case errors.Is(err, database.ErrNoPay):
		fail(w, http.StatusConflict, "Add this employee's salary details first.")
	case errors.Is(err, database.ErrPaid):
		fail(w, http.StatusConflict, "This month is already marked as paid.")
	case errors.Is(err, database.ErrStale):
		fail(w, http.StatusConflict, "The calculated salary has changed. Check the new amount and try again.")
	case err != nil:
		internal(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) undoPayment(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	err := s.db.UndoPayment(r.Context(), id)
	if errors.Is(err, database.ErrNotFound) {
		fail(w, http.StatusNotFound, "This payment could not be found.")
	} else if err != nil {
		internal(w, err)
	} else {
		w.WriteHeader(http.StatusNoContent)
	}
}
