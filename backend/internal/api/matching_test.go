package api

import (
	"testing"
	"time"
)

func TestNextRewardRelease(t *testing.T) {
	cases := []struct{ at, want string }{
		{"2026-12-31T22:00:00+05:30", "2027-01-25T21:30:00+05:30"},
		{"2027-01-25T21:29:59+05:30", "2027-01-25T21:30:00+05:30"},
		{"2027-01-25T21:30:00+05:30", "2027-02-25T21:30:00+05:30"},
		{"2027-01-31T20:00:00Z", "2027-02-25T21:30:00+05:30"}, // already 1 Feb in India
		{"2027-12-26T00:00:00Z", "2028-01-25T21:30:00+05:30"},
	}
	for _, c := range cases {
		at, _ := time.Parse(time.RFC3339, c.at)
		if got := nextRewardRelease(at).Format(time.RFC3339); got != c.want {
			t.Errorf("nextRewardRelease(%s) = %s, want %s", c.at, got, c.want)
		}
	}
}

func TestMatchingDay(t *testing.T) {
	clock := 21*time.Hour + 30*time.Minute
	cases := []struct{ at, day string }{
		{"2026-12-28T21:29:59+05:30", "2026-12-28"},
		{"2026-12-28T21:30:00+05:30", "2026-12-29"}, // from the payout on: the next day
		{"2026-12-28T00:10:00+05:30", "2026-12-28"}, // still the 27th in UTC
		{"2026-12-31T21:30:00+05:30", "2027-01-01"}, // the month's last payout closes it
		{"2026-12-31T15:59:00Z", "2026-12-31"},
	}
	for _, c := range cases {
		at, _ := time.Parse(time.RFC3339, c.at)
		if got := matchingDay(at, clock).Format("2006-01-02"); got != c.day {
			t.Errorf("matchingDay(%s) = %s, want %s", c.at, got, c.day)
		}
	}
	if got := lastDayOf(monthOf(time.Date(2028, 2, 10, 0, 0, 0, 0, time.UTC))).Format("2006-01-02"); got != "2028-02-29" {
		t.Errorf("last day of Feb 2028 = %s", got)
	}
}
