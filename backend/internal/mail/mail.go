// Package mail sends the branded emails (HTML with a plain-text copy) over SMTP.
//
// Port 465 uses TLS from the start; any other port (usually 587) upgrades with
// STARTTLS. A connection is only allowed to stay unencrypted when the server is
// on this machine (a local test mailbox), so passwords and codes never cross
// the network in the clear.
package mail

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"mime"
	"net"
	"net/smtp"
	"strings"
	"time"
)

type Sender struct {
	Host     string
	Port     string
	Username string
	Password string
	From     string // address, e.g. no-reply@example.com
	FromName string // shown name, e.g. Make A Deal
}

// Enabled reports whether enough is configured to send.
func (s *Sender) Enabled() bool { return s != nil && s.Host != "" && s.From != "" }

func isLocal(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func hasLineBreak(v string) bool { return strings.ContainsAny(v, "\r\n") }

// Send delivers one message to a single recipient.
func (s *Sender) Send(ctx context.Context, to, subject string, msg Message) error {
	if !s.Enabled() {
		return errors.New("mail: not configured")
	}
	if hasLineBreak(to) || hasLineBreak(subject) || hasLineBreak(s.From) || hasLineBreak(s.FromName) || !strings.Contains(to, "@") {
		return errors.New("mail: invalid header value")
	}
	raw, err := s.message(to, subject, msg)
	if err != nil {
		return fmt.Errorf("mail: build: %w", err)
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(30 * time.Second)
	}
	addr := net.JoinHostPort(s.Host, s.Port)
	tlsCfg := &tls.Config{ServerName: s.Host, MinVersion: tls.VersionTLS12}
	dialer := &net.Dialer{Deadline: deadline}

	var conn net.Conn
	if s.Port == "465" {
		conn, err = tls.DialWithDialer(dialer, "tcp", addr, tlsCfg)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return fmt.Errorf("mail: connect: %w", err)
	}
	_ = conn.SetDeadline(deadline)
	c, err := smtp.NewClient(conn, s.Host)
	if err != nil {
		conn.Close()
		return fmt.Errorf("mail: hello: %w", err)
	}
	defer c.Close()

	if s.Port != "465" {
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(tlsCfg); err != nil {
				return fmt.Errorf("mail: starttls: %w", err)
			}
		} else if !isLocal(s.Host) {
			return errors.New("mail: server does not offer STARTTLS; refusing to send unencrypted")
		}
	}
	if s.Username != "" {
		if err := c.Auth(smtp.PlainAuth("", s.Username, s.Password, s.Host)); err != nil {
			return fmt.Errorf("mail: auth: %w", err)
		}
	}
	if err := c.Mail(s.From); err != nil {
		return fmt.Errorf("mail: from: %w", err)
	}
	if err := c.Rcpt(to); err != nil {
		return fmt.Errorf("mail: rcpt: %w", err)
	}
	w, err := c.Data()
	if err != nil {
		return fmt.Errorf("mail: data: %w", err)
	}
	if _, err := w.Write(raw); err != nil {
		return fmt.Errorf("mail: write: %w", err)
	}
	if err := w.Close(); err != nil {
		return fmt.Errorf("mail: send: %w", err)
	}
	return c.Quit()
}

// message builds the email: plain text, or HTML with its banner picture; the
// mail app shows the last one it supports.
func (s *Sender) message(to, subject string, msg Message) ([]byte, error) {
	html, err := msg.html()
	if err != nil {
		return nil, err
	}
	from := s.From
	if s.FromName != "" {
		from = mime.QEncoding.Encode("utf-8", s.FromName) + " <" + s.From + ">"
	}
	id := make([]byte, 12)
	_, _ = rand.Read(id)
	domain := s.From[strings.LastIndex(s.From, "@")+1:]
	var b strings.Builder
	b.WriteString("From: " + from + "\r\n")
	b.WriteString("To: " + to + "\r\n")
	b.WriteString("Subject: " + mime.QEncoding.Encode("utf-8", subject) + "\r\n")
	b.WriteString("Date: " + time.Now().UTC().Format(time.RFC1123Z) + "\r\n")
	b.WriteString("Message-ID: <" + hex.EncodeToString(id) + "@" + domain + ">\r\n")
	b.WriteString("MIME-Version: 1.0\r\n")
	alt, rel := "alt-"+hex.EncodeToString(id), "rel-"+hex.EncodeToString(id)
	// net/smtp's data writer does the SMTP dot-stuffing itself.
	part := func(boundary, headers, body string) {
		b.WriteString("--" + boundary + "\r\n" + headers + "\r\n\r\n")
		for _, line := range strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n") {
			b.WriteString(line + "\r\n")
		}
	}
	b.WriteString("Content-Type: multipart/alternative; boundary=\"" + alt + "\"\r\n\r\n")
	part(alt, "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit", msg.text())
	b.WriteString("--" + alt + "\r\nContent-Type: multipart/related; type=\"text/html\"; boundary=\"" + rel + "\"\r\n\r\n")
	part(rel, "Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit", html)
	part(rel, "Content-Type: image/jpeg\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <"+bannerCID+">\r\n"+
		"Content-Disposition: inline; filename=\"makeadeal.jpg\"", bannerBase64)
	b.WriteString("--" + rel + "--\r\n--" + alt + "--\r\n")
	return []byte(b.String()), nil
}

// bannerBase64 is the banner in base64, in lines of 76 characters.
var bannerBase64 = func() string {
	enc := base64.StdEncoding.EncodeToString(bannerJPG)
	var b strings.Builder
	for len(enc) > 76 {
		b.WriteString(enc[:76] + "\n")
		enc = enc[76:]
	}
	return b.String() + enc
}()
