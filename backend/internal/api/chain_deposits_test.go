package api

import (
	"testing"
	"time"
)

func TestAtomicToBDX(t *testing.T) {
	cases := []struct {
		atomic uint64
		dec    int
		want   string
	}{
		{1_000_000_000, 9, "1.00000000"},
		{123_456_789_012, 9, "123.45678901"}, // 9th decimal is dropped (rounded down)
		{9, 9, "0.00000000"},
		{10, 9, "0.00000001"},
		{15_640_000_000, 9, "15.64000000"},
		{12_345, 8, "0.00012345"},
		{5, 2, "0.05000000"},
		{18_446_744_073_709_551_615, 9, "18446744073.70955161"},
	}
	for _, c := range cases {
		if got := atomicToBDX(c.atomic, c.dec); got != c.want {
			t.Errorf("atomicToBDX(%d, %d) = %s, want %s", c.atomic, c.dec, got, c.want)
		}
	}
}

func TestTransferUnlocked(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	cases := []struct {
		unlock, height uint64
		want           bool
	}{
		{0, 100, true},
		{100, 100, true},
		{101, 100, false},
		{1_799_999_999, 0, true},
		{1_800_000_001, 0, false},
	}
	for _, c := range cases {
		if got := (chainTransfer{UnlockTime: c.unlock}).unlocked(c.height, now); got != c.want {
			t.Errorf("unlock %d at height %d = %v, want %v", c.unlock, c.height, got, c.want)
		}
	}
}
