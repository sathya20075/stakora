// Package govid defines, per country, the government ID collected at sign-up
// (e.g. Aadhaar for India) and how to normalise and validate it. One ID number
// may belong to only one Make A Deal account.
package govid

import (
	"regexp"
	"sort"
	"strings"
)

// Country describes the national ID requested for users of one country.
type Country struct {
	Code        string `json:"code"`        // ISO 3166-1 alpha-2
	Name        string `json:"name"`        // country name
	IDType      string `json:"id_type"`     // stable machine key, e.g. AADHAAR
	IDLabel     string `json:"id_label"`    // shown to the user, e.g. "Aadhaar number"
	Placeholder string `json:"placeholder"` // example format
	Numeric     bool   `json:"numeric"`     // digits only (for the mobile keypad)
	MaxLength   int    `json:"max_length"`  // input length incl. separators users may type

	pattern *regexp.Regexp       // matched against the normalised value
	check   func(id string) bool // optional extra validation (checksums etc.)
}

// Normalize strips spaces, dashes and dots and upper-cases letters, so
// "1234 5678 9012" and "1234-5678-9012" are the same ID.
func Normalize(id string) string {
	return strings.ToUpper(strings.Map(func(r rune) rune {
		switch r {
		case ' ', '-', '.', '/', '\t':
			return -1
		}
		return r
	}, strings.TrimSpace(id)))
}

// Valid reports whether the normalised id is acceptable for this country.
func (c *Country) Valid(id string) bool {
	if !c.pattern.MatchString(id) {
		return false
	}
	return c.check == nil || c.check(id)
}

// Last4 is what we keep in clear text for display ("XXXX XXXX 1234").
func Last4(id string) string {
	if len(id) <= 4 {
		return id
	}
	return id[len(id)-4:]
}

var countries = map[string]*Country{
	"IN": {Code: "IN", Name: "India", IDType: "AADHAAR", IDLabel: "Aadhaar number",
		Placeholder: "1234 5678 9012", Numeric: true, MaxLength: 14,
		pattern: regexp.MustCompile(`^[2-9]\d{11}$`), check: verhoeffValid},
	"US": {Code: "US", Name: "United States", IDType: "SSN", IDLabel: "Social Security Number",
		Placeholder: "123-45-6789", Numeric: true, MaxLength: 11,
		pattern: regexp.MustCompile(`^\d{9}$`), check: ssnValid},
	"GB": {Code: "GB", Name: "United Kingdom", IDType: "NINO", IDLabel: "National Insurance number",
		Placeholder: "QQ 12 34 56 C", MaxLength: 13,
		pattern: regexp.MustCompile(`^[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$`), check: ninoValid},
	"AE": {Code: "AE", Name: "United Arab Emirates", IDType: "EMIRATES_ID", IDLabel: "Emirates ID number",
		Placeholder: "784-1990-1234567-1", Numeric: true, MaxLength: 18,
		pattern: regexp.MustCompile(`^784\d{12}$`)},
	"SG": {Code: "SG", Name: "Singapore", IDType: "NRIC", IDLabel: "NRIC / FIN",
		Placeholder: "S1234567D", MaxLength: 9,
		pattern: regexp.MustCompile(`^[STFGM]\d{7}[A-Z]$`)},
	"MY": {Code: "MY", Name: "Malaysia", IDType: "MYKAD", IDLabel: "MyKad number",
		Placeholder: "900101-14-5678", Numeric: true, MaxLength: 14,
		pattern: regexp.MustCompile(`^\d{12}$`)},
	"PK": {Code: "PK", Name: "Pakistan", IDType: "CNIC", IDLabel: "CNIC number",
		Placeholder: "12345-1234567-1", Numeric: true, MaxLength: 15,
		pattern: regexp.MustCompile(`^\d{13}$`)},
	"BD": {Code: "BD", Name: "Bangladesh", IDType: "NID", IDLabel: "National ID number",
		Placeholder: "1234567890", Numeric: true, MaxLength: 17,
		pattern: regexp.MustCompile(`^(\d{10}|\d{13}|\d{17})$`)},
	"LK": {Code: "LK", Name: "Sri Lanka", IDType: "NIC", IDLabel: "NIC number",
		Placeholder: "199012345678", MaxLength: 12,
		pattern: regexp.MustCompile(`^(\d{9}[VX]|\d{12})$`)},
	"NP": {Code: "NP", Name: "Nepal", IDType: "NID", IDLabel: "National ID number",
		Placeholder: "1234567890", Numeric: true, MaxLength: 10,
		pattern: regexp.MustCompile(`^\d{10}$`)},
}

// Lookup returns the country for an ISO code, or nil if unsupported.
func Lookup(code string) *Country { return countries[strings.ToUpper(strings.TrimSpace(code))] }

// List returns all supported countries, India first, then by name.
func List() []*Country {
	out := make([]*Country, 0, len(countries))
	for _, c := range countries {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		if (out[i].Code == "IN") != (out[j].Code == "IN") {
			return out[i].Code == "IN"
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// ---------- validators ----------

// Verhoeff checksum (used by Aadhaar's last digit).
var (
	vD = [10][10]int{
		{0, 1, 2, 3, 4, 5, 6, 7, 8, 9}, {1, 2, 3, 4, 0, 6, 7, 8, 9, 5},
		{2, 3, 4, 0, 1, 7, 8, 9, 5, 6}, {3, 4, 0, 1, 2, 8, 9, 5, 6, 7},
		{4, 0, 1, 2, 3, 9, 5, 6, 7, 8}, {5, 9, 8, 7, 6, 0, 4, 3, 2, 1},
		{6, 5, 9, 8, 7, 1, 0, 4, 3, 2}, {7, 6, 5, 9, 8, 2, 1, 0, 4, 3},
		{8, 7, 6, 5, 9, 3, 2, 1, 0, 4}, {9, 8, 7, 6, 5, 4, 3, 2, 1, 0},
	}
	vP = [8][10]int{
		{0, 1, 2, 3, 4, 5, 6, 7, 8, 9}, {1, 5, 7, 6, 2, 8, 3, 0, 9, 4},
		{5, 8, 0, 3, 7, 9, 6, 1, 4, 2}, {8, 9, 1, 6, 0, 4, 3, 5, 2, 7},
		{9, 4, 5, 3, 1, 2, 6, 8, 7, 0}, {4, 2, 8, 6, 5, 7, 3, 9, 0, 1},
		{2, 7, 9, 3, 8, 0, 6, 4, 1, 5}, {7, 0, 4, 6, 9, 1, 3, 2, 5, 8},
	}
)

func verhoeffValid(num string) bool {
	c := 0
	for i := 0; i < len(num); i++ {
		d := int(num[len(num)-1-i] - '0')
		if d < 0 || d > 9 {
			return false
		}
		c = vD[c][vP[i%8][d]]
	}
	return c == 0
}

// ssnValid rejects numbers the SSA never issues.
func ssnValid(s string) bool {
	area, group, serial := s[:3], s[3:5], s[5:]
	return area != "000" && area != "666" && area[0] != '9' && group != "00" && serial != "0000"
}

// ninoValid rejects prefixes HMRC never allocates.
func ninoValid(s string) bool {
	switch s[:2] {
	case "BG", "GB", "KN", "NK", "NT", "TN", "ZZ":
		return false
	}
	return true
}
