package mail

import (
	"bytes"
	"encoding/base64"
	"io"
	"mime"
	"mime/multipart"
	netmail "net/mail"
	"strings"
	"testing"
)

// parts returns the plain text, HTML and picture of a built message, reading it
// the way a mail app would.
func parts(t *testing.T, raw []byte) (text, html string, picture []byte) {
	t.Helper()
	m, err := netmail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	var walk func(contentType, encoding string, body io.Reader)
	walk = func(contentType, encoding string, body io.Reader) {
		kind, params, err := mime.ParseMediaType(contentType)
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(kind, "multipart/") {
			r := multipart.NewReader(body, params["boundary"])
			for {
				p, err := r.NextPart()
				if err == io.EOF {
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				if kind == "multipart/related" && strings.HasPrefix(p.Header.Get("Content-Type"), "image/") && p.Header.Get("Content-ID") != "<"+bannerCID+">" {
					t.Errorf("wrong Content-ID %q", p.Header.Get("Content-ID"))
				}
				walk(p.Header.Get("Content-Type"), p.Header.Get("Content-Transfer-Encoding"), p)
			}
		}
		if encoding == "base64" {
			body = base64.NewDecoder(base64.StdEncoding, body)
		}
		b, err := io.ReadAll(body)
		if err != nil {
			t.Fatal(err)
		}
		switch kind {
		case "text/plain":
			text = string(b)
		case "text/html":
			html = string(b)
		case "image/jpeg":
			picture = b
		default:
			t.Errorf("unexpected part %s", kind)
		}
	}
	walk(m.Header.Get("Content-Type"), "", m.Body)
	return
}

func TestMessage(t *testing.T) {
	s := &Sender{From: "no-reply@example.com", FromName: "Make A Deal"}
	msg := Message{Title: "Transfer code", Hello: "Zoë", Intro: `To @bob (<img src=x onerror=1> & Co)`, Code: "012345",
		LinkLabel: "Open", LinkURL: "https://makeadeal.global/activate?token=a_b-C", Expiry: "Ten minutes.", Warning: "Don't share it."}
	raw, err := s.message("a@example.com", "Your code", msg)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range bytes.Split(raw, []byte("\r\n")) {
		if len(line) > 998 || bytes.ContainsAny(line, "\r\n") {
			t.Fatalf("bad line (%d bytes): %.80q", len(line), line)
		}
	}
	text, html, picture := parts(t, raw)
	for _, want := range []string{"Hello Zoë,", "\r\n    012345\r\n", msg.LinkURL, msg.Expiry, msg.Warning, "Regards,\r\nMake A Deal\r\nsupport@makeadeal.global"} {
		if !strings.Contains(text, want) {
			t.Errorf("text is missing %q in:\n%s", want, text)
		}
	}
	for _, want := range []string{"Hello Zoë,", ">012345<", `href="https://makeadeal.global/activate?token=a_b-C"`, `src="cid:` + bannerCID + `"`,
		`alt="Make A Deal"`, "Regards,", `href="mailto:support@makeadeal.global"`, "&lt;img src=x"} {
		if !strings.Contains(html, want) {
			t.Errorf("html is missing %q", want)
		}
	}
	if strings.Contains(html, "<img src=x") || strings.Contains(html, "ZgotmplZ") {
		t.Error("html is not escaped properly")
	}
	if !bytes.Equal(picture, bannerJPG) {
		t.Error("the banner did not survive")
	}
	if len(raw) > 100_000 { // keep one-time codes quick to send and open
		t.Errorf("message is %d bytes", len(raw))
	}
}

func TestEmptyFieldsAreLeftOut(t *testing.T) {
	m := Message{Title: "Password changed", Intro: "It was changed."}
	html, err := m.html()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(html, "letter-spacing") || strings.Contains(html, "copy this link") {
		t.Error("empty code or link shown")
	}
	if got := m.text(); got != "Hello,\n\nIt was changed.\n\nRegards,\nMake A Deal\nsupport@makeadeal.global" {
		t.Errorf("text: %q", got)
	}
}
