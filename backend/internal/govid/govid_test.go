package govid

import "testing"

func TestAadhaar(t *testing.T) {
	in := Lookup("in")
	cases := map[string]bool{
		"2345 6789 0124": true, // valid Verhoeff check digit
		"234567890124":   true,
		"2345-6789-0124": true,
		"234567890123":   false, // wrong check digit
		"123456789012":   false, // cannot start with 0 or 1
		"23456789012":    false, // 11 digits
		"abcd56789012":   false,
	}
	for raw, want := range cases {
		if got := in.Valid(Normalize(raw)); got != want {
			t.Errorf("Aadhaar %q: got %v, want %v", raw, got, want)
		}
	}
}

func TestVerhoeffKnown(t *testing.T) {
	// Standard Verhoeff example: 236 has check digit 3.
	if !verhoeffValid("2363") || verhoeffValid("2364") {
		t.Fatal("verhoeff reference vector failed")
	}
}

func TestOthers(t *testing.T) {
	cases := []struct {
		cc, id string
		want   bool
	}{
		{"US", "123-45-6789", true},
		{"US", "000-45-6789", false},
		{"US", "666-45-6789", false},
		{"GB", "AB 12 34 56 C", true},
		{"GB", "GB 12 34 56 C", false},
		{"AE", "784-1990-1234567-1", true},
		{"SG", "s1234567d", true},
		{"PK", "12345-1234567-1", true},
		{"LK", "901234567v", true},
	}
	for _, c := range cases {
		if got := Lookup(c.cc).Valid(Normalize(c.id)); got != c.want {
			t.Errorf("%s %q: got %v, want %v", c.cc, c.id, got, c.want)
		}
	}
	if Lookup("XX") != nil {
		t.Error("unknown country should be nil")
	}
	if List()[0].Code != "IN" {
		t.Error("India should be listed first")
	}
}
