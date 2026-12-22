package api

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestDecodeProofImage(t *testing.T) {
	png := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 64)...)
	jpg := append([]byte{0xFF, 0xD8, 0xFF, 0xE0}, make([]byte, 64)...)
	webp := append([]byte("RIFF\x00\x00\x00\x00WEBPVP8 "), make([]byte, 64)...)
	b64 := base64.StdEncoding.EncodeToString

	cases := []struct {
		name, in, wantType string
		ok                 bool
	}{
		{"png data url", "data:image/png;base64," + b64(png), "image/png", true},
		{"jpeg plain base64", b64(jpg), "image/jpeg", true},
		{"webp", "data:image/webp;base64," + b64(webp), "image/webp", true},
		{"type taken from bytes, not the label", "data:image/png;base64," + b64(jpg), "image/jpeg", true},
		{"empty", "", "", false},
		{"not base64", "data:image/png;base64,@@@", "", false},
		{"data url without base64", "data:image/png," + b64(png), "", false},
		{"html is refused", b64([]byte("<html><script>alert(1)</script></html>")), "", false},
		{"pdf is refused", b64([]byte("%PDF-1.4 hello")), "", false},
		{"too large", b64(append(png, make([]byte, maxProofBytes)...)), "", false},
	}
	for _, c := range cases {
		data, ct, problem := decodeProofImage(c.in)
		if c.ok != (problem == "") {
			t.Errorf("%s: problem = %q, want ok=%v", c.name, problem, c.ok)
			continue
		}
		if c.ok && (ct != c.wantType || len(data) == 0) {
			t.Errorf("%s: type = %q (len %d), want %q", c.name, ct, len(data), c.wantType)
		}
		if !c.ok && strings.TrimSpace(problem) == "" {
			t.Errorf("%s: expected a message", c.name)
		}
	}
}
