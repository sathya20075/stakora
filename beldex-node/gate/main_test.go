package main

import (
	"net/http/httptest"
	"testing"
)

func TestAuthorized(t *testing.T) {
	const tok = "0123456789abcdef0123456789abcdef"
	cases := map[string]bool{
		"Bearer " + tok:       true,
		"Bearer " + tok + "x": false,
		"bearer " + tok:       false,
		tok:                   false,
		"Bearer ":             false,
		"":                    false,
	}
	for h, want := range cases {
		r := httptest.NewRequest("POST", "/json_rpc", nil)
		if h != "" {
			r.Header.Set("Authorization", h)
		}
		if got := authorized(r, tok); got != want {
			t.Errorf("authorized(%q) = %v, want %v", h, got, want)
		}
	}
}

func TestAllowlistIsReadOnly(t *testing.T) {
	for _, m := range []string{"query_key", "transfer", "transfer_split", "sweep_all", "open_wallet",
		"generate_from_keys", "restore_deterministic_wallet", "stop_wallet", "relay_tx", "sign", "export_outputs"} {
		if allowed[m] {
			t.Errorf("method %s must not be allowed", m)
		}
	}
}
