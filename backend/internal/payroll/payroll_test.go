package payroll

import (
	"slices"
	"testing"
	"time"
)

func at(clock string) time.Time {
	t, err := time.Parse("2006-01-02 15:04:05", "2026-12-01 "+clock)
	if err != nil {
		panic(err)
	}
	return t
}

func pause(start, end string) Interval {
	interval := Interval{Start: at(start)}
	if end != "" {
		stop := at(end)
		interval.End = &stop
	}
	return interval
}

func TestMinutes(t *testing.T) {
	cases := []struct {
		name         string
		in, out      string
		breaks       []Interval
		worked, rest int
	}{
		{"no break", "09:00:00", "17:00:00", nil, 480, 0},
		{"two breaks", "09:00:00", "18:00:00", []Interval{pause("11:00:00", "11:15:00"), pause("13:00:00", "13:45:00")}, 480, 60},
		{"seconds never cost a minute", "09:00:45", "17:00:10", nil, 480, 0},
		{"open break runs to check-out", "09:00:00", "17:00:00", []Interval{pause("16:00:00", "")}, 420, 60},
		{"break outside the shift is clipped", "09:00:00", "10:00:00", []Interval{pause("08:30:00", "09:10:00")}, 50, 10},
		{"check-out before check-in", "09:00:00", "08:00:00", nil, 0, 0},
	}
	for _, c := range cases {
		worked, rest := Minutes(at(c.in), at(c.out), c.breaks)
		if worked != c.worked || rest != c.rest {
			t.Errorf("%s: got %d worked and %d break, want %d and %d", c.name, worked, rest, c.worked, c.rest)
		}
	}
}

func TestCalculate(t *testing.T) {
	fullMonth := slices.Repeat([]int{480}, 27)
	cases := []struct {
		name                  string
		terms                 Terms
		days                  []int
		base, overtime, total int64
	}{
		{"hourly pays every minute at one rate", Terms{Hourly, 10000, 15000, 480}, []int{480, 570}, 175000, 0, 175000},
		{"daily pays part of a short day", Terms{Daily, 80000, 0, 480}, []int{480, 240}, 120000, 0, 120000},
		{"daily caps a long day and adds overtime", Terms{Daily, 80000, 15000, 480}, []int{600}, 80000, 30000, 110000},
		{"overtime without a rate is unpaid", Terms{Daily, 80000, 0, 480}, []int{600}, 80000, 0, 80000},
		{"a long day does not make up for a short one", Terms{Daily, 80000, 0, 480}, []int{600, 360}, 140000, 0, 140000},
		{"full attendance earns the whole monthly salary", Terms{Monthly, 2600000, 0, 480}, fullMonth, 2600000, 0, 2600000},
		{"half the month earns a share", Terms{Monthly, 2700000, 0, 480}, fullMonth[:10], 1000000, 0, 1000000},
		{"no attendance earns nothing", Terms{Monthly, 2600000, 0, 480}, nil, 0, 0, 0},
		{"rounds to the nearest paisa", Terms{Hourly, 10001, 0, 480}, []int{20}, 3334, 0, 3334},
	}
	for _, c := range cases {
		pay := Calculate(c.terms, 27, c.days)
		if pay.Base != c.base || pay.Overtime != c.overtime || pay.Total != c.total {
			t.Errorf("%s: got %d + %d = %d, want %d + %d = %d", c.name, pay.Base, pay.Overtime, pay.Total, c.base, c.overtime, c.total)
		}
	}
}

func TestDefaultWorkingDays(t *testing.T) {
	for month, want := range map[time.Month]int{time.February: 24, time.November: 25, time.December: 27} {
		if got := DefaultWorkingDays(time.Date(2026, month, 1, 0, 0, 0, 0, time.UTC)); got != want {
			t.Errorf("%s: got %d, want %d", month, got, want)
		}
	}
}
