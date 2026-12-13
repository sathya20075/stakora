package api

import "testing"

func TestSameAmount(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"1398.3057", "1398.30570000", true},
		{"1398.3057", "1398.30570001", false},
		{"99", "99.00000000", true},
		{"0.1", "0.10000000", true},
		{"", "0", false},
		{"1e3", "1000", false},
		{"-1", "-1", false},
	}
	for _, c := range cases {
		if got := sameAmount(c.a, c.b); got != c.want {
			t.Errorf("sameAmount(%q, %q) = %v, want %v", c.a, c.b, got, c.want)
		}
	}
}
