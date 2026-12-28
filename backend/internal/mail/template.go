package mail

import (
	_ "embed"
	"html/template"
	"strings"
)

// SupportEmail is the address members can write to, shown under every email.
const SupportEmail = "support@makeadeal.global"

// bannerJPG is the picture at the top of every email (drawn in banner.svg). It
// is sent inside the message, so it shows without loading anything remote.
//
//go:embed banner.jpg
var bannerJPG []byte

const bannerCID = "banner@makeadeal.global"

// Message is the content of one email. The branded HTML version and the plain
// text version are both made from it, so they always say the same. Empty
// fields are left out.
type Message struct {
	Title     string // heading, e.g. "Password reset code"
	Hello     string // name to greet; empty = "Hello,"
	Intro     string // what this email is about
	Code      string // one-time code, shown large
	LinkLabel string // button text
	LinkURL   string
	Expiry    string // how long the code or link works
	Warning   string // what to do if the member didn't ask for this
}

func (m Message) Greeting() string {
	if n := strings.TrimSpace(m.Hello); n != "" {
		return "Hello " + n + ","
	}
	return "Hello,"
}

func (m Message) text() string {
	parts := []string{m.Greeting(), m.Intro}
	if m.Code != "" {
		parts = append(parts, "    "+m.Code)
	}
	if m.LinkURL != "" {
		parts = append(parts, m.LinkLabel+":\n"+m.LinkURL)
	}
	parts = append(parts, m.Expiry, m.Warning, "Regards,\nMake A Deal\n"+SupportEmail)
	kept := parts[:0]
	for _, p := range parts {
		if p != "" {
			kept = append(kept, p)
		}
	}
	return strings.Join(kept, "\n\n")
}

func (m Message) html() (string, error) {
	var b strings.Builder
	err := htmlTemplate.Execute(&b, struct {
		Message
		Banner  template.URL
		Support string
	}{m, "cid:" + bannerCID, SupportEmail})
	return b.String(), err
}

// Mail apps only support old-style HTML: tables for layout, styles on each tag.
var htmlTemplate = template.Must(template.New("email").Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>{{.Title}}</title>
</head>
<body style="margin:0;padding:0;background-color:#eaf2fd;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#eaf2fd;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#ffffff;border:1px solid #d8e4f4;border-radius:12px;overflow:hidden;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f1b33;">
<tr><td align="center" bgcolor="#0f1b33" style="background-color:#0f1b33;color:#f0b90b;font-size:28px;font-weight:bold;line-height:1.2;">
<img src="{{.Banner}}" width="600" alt="Make A Deal" style="display:block;width:100%;max-width:600px;height:auto;border:0;">
</td></tr>
<tr><td style="padding:32px 28px 8px;">
<h1 style="margin:0 0 20px;font-size:22px;line-height:1.3;color:#0f1b33;">{{.Title}}</h1>
<p style="margin:0 0 12px;font-size:16px;line-height:1.6;">{{.Greeting}}</p>
<p style="margin:0 0 20px;font-size:16px;line-height:1.6;">{{.Intro}}</p>
{{- if .Code}}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;">
<tr><td align="center" bgcolor="#f3f8fe" style="background-color:#f3f8fe;border:1px solid #c3d3ea;border-radius:10px;padding:20px 8px;font-family:Consolas,Menlo,'Courier New',monospace;font-size:34px;font-weight:bold;letter-spacing:8px;color:#1e3a8a;">{{.Code}}</td></tr>
</table>
{{- end}}
{{- if .LinkURL}}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;">
<tr><td align="center" bgcolor="#1d4ed8" style="background-color:#1d4ed8;border-radius:10px;"><a href="{{.LinkURL}}" style="display:inline-block;padding:14px 26px;font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;">{{.LinkLabel}}</a></td></tr>
</table>
<p style="margin:0 0 20px;font-size:13px;line-height:1.6;color:#5b6880;">If the button doesn't work, copy this link into your browser:<br><a href="{{.LinkURL}}" style="color:#1d4ed8;word-break:break-all;">{{.LinkURL}}</a></p>
{{- end}}
{{- if .Expiry}}
<p style="margin:0 0 12px;font-size:16px;line-height:1.6;">{{.Expiry}}</p>
{{- end}}
{{- if .Warning}}
<p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#4a5872;">{{.Warning}}</p>
{{- end}}
</td></tr>
<tr><td style="padding:0 28px 28px;">
<p style="margin:0;padding-top:20px;border-top:1px solid #e6eef9;font-size:15px;line-height:1.6;">Regards,<br><strong>Make A Deal</strong><br><a href="mailto:{{.Support}}" style="color:#1d4ed8;">{{.Support}}</a></p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`))
