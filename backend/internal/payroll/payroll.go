// Package payroll turns shift times into worked minutes and worked minutes into pay.
// Money is in minor units (paise for INR) and time is in whole minutes, so every total
// can be checked by hand against the clock times staff see.
package payroll

import "time"

const (
	Hourly  = "hourly"
	Daily   = "daily"
	Monthly = "monthly"
)

type Interval struct {
	Start time.Time  `json:"startedAt"`
	End   *time.Time `json:"endedAt"`
}

// Minutes splits a shift into worked and break minutes. A break that is still open runs to the end of the shift.
func Minutes(in, out time.Time, breaks []Interval) (worked, rest int) {
	in, out = in.Truncate(time.Minute), out.Truncate(time.Minute)
	if !out.After(in) {
		return 0, 0
	}
	clip := func(t time.Time) time.Time {
		t = t.Truncate(time.Minute)
		if t.Before(in) {
			return in
		}
		if t.After(out) {
			return out
		}
		return t
	}
	for _, pause := range breaks {
		end := out
		if pause.End != nil {
			end = clip(*pause.End)
		}
		if start := clip(pause.Start); end.After(start) {
			rest += int(end.Sub(start) / time.Minute)
		}
	}
	return max(0, int(out.Sub(in)/time.Minute)-rest), rest
}

type Terms struct {
	Type          string `json:"type"`
	Rate          int64  `json:"rate"`
	OvertimeRate  int64  `json:"overtimeRate"`
	MinutesPerDay int    `json:"minutesPerDay"`
}

type Pay struct {
	Terms
	WorkingDays     int   `json:"workingDays"`
	RegularMinutes  int   `json:"regularMinutes"`
	OvertimeMinutes int   `json:"overtimeMinutes"`
	Base            int64 `json:"base"`
	Overtime        int64 `json:"overtime"`
	Total           int64 `json:"total"`
}

// Split separates each day's minutes into those inside the standard day and those beyond it.
func Split(minutesPerDay int, days []int) (regular, overtime int) {
	for _, worked := range days {
		regular += min(worked, minutesPerDay)
		overtime += max(0, worked-minutesPerDay)
	}
	return regular, overtime
}

// Calculate prices a month. Hourly pay covers every worked minute at one rate. Daily and monthly pay
// cover each day up to the standard day, in proportion to the time worked, and pay longer days
// at the overtime rate.
func Calculate(terms Terms, workingDays int, days []int) Pay {
	pay := Pay{Terms: terms, WorkingDays: workingDays}
	pay.RegularMinutes, pay.OvertimeMinutes = Split(terms.MinutesPerDay, days)
	switch terms.Type {
	case Hourly:
		pay.RegularMinutes, pay.OvertimeMinutes = pay.RegularMinutes+pay.OvertimeMinutes, 0
		pay.Base = share(terms.Rate, pay.RegularMinutes, 60)
	case Daily:
		pay.Base = share(terms.Rate, pay.RegularMinutes, terms.MinutesPerDay)
	case Monthly:
		pay.Base = share(terms.Rate, pay.RegularMinutes, terms.MinutesPerDay*workingDays)
	}
	pay.Overtime = share(terms.OvertimeRate, pay.OvertimeMinutes, 60)
	pay.Total = pay.Base + pay.Overtime
	return pay
}

// share returns rate × part ÷ whole, rounded half up.
func share(rate int64, part, whole int) int64 {
	if whole <= 0 {
		return 0
	}
	return (rate*int64(part) + int64(whole)/2) / int64(whole)
}

// DefaultWorkingDays counts the days in a month except Sundays.
func DefaultWorkingDays(month time.Time) int {
	days := 0
	for day := time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, time.UTC); day.Month() == month.Month(); day = day.AddDate(0, 0, 1) {
		if day.Weekday() != time.Sunday {
			days++
		}
	}
	return days
}
