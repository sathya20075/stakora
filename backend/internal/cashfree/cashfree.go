// Package cashfree is a minimal client for Cashfree's Verification Suite
// (Bank Account Verification / penny-drop, synchronous V2 endpoint).
//
// Docs: https://www.cashfree.com/docs/api-reference/vrs/v2/bav-v2/bank-account-verification-sync-v2
// Always confirm endpoint paths / headers against the current Cashfree docs
// before going live; they version their APIs.
package cashfree

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

type Options struct {
	Env           string // mock | sandbox | production
	ClientID      string
	ClientSecret  string
	APIVersion    string
	PublicKeyPath string // optional; enables X-Cf-Signature (needed when your server IP is not whitelisted)
}

type Client struct {
	baseURL    string
	clientID   string
	secret     string
	apiVersion string
	publicKey  *rsa.PublicKey
	mock       bool
	http       *http.Client
}

func New(o Options) (*Client, error) {
	c := &Client{
		clientID:   o.ClientID,
		secret:     o.ClientSecret,
		apiVersion: o.APIVersion,
		http:       &http.Client{Timeout: 20 * time.Second},
	}
	switch o.Env {
	case "mock":
		c.mock = true
	case "sandbox":
		c.baseURL = "https://sandbox.cashfree.com"
	case "production":
		c.baseURL = "https://api.cashfree.com"
	default:
		return nil, fmt.Errorf("unknown cashfree env %q", o.Env)
	}
	if o.PublicKeyPath != "" {
		pemBytes, err := os.ReadFile(o.PublicKeyPath)
		if err != nil {
			return nil, fmt.Errorf("read cashfree public key: %w", err)
		}
		block, _ := pem.Decode(pemBytes)
		if block == nil {
			return nil, errors.New("cashfree public key: invalid PEM")
		}
		pub, err := x509.ParsePKIXPublicKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("cashfree public key: %w", err)
		}
		rsaPub, ok := pub.(*rsa.PublicKey)
		if !ok {
			return nil, errors.New("cashfree public key is not RSA")
		}
		c.publicKey = rsaPub
	}
	return c, nil
}

func (c *Client) IsMock() bool { return c.mock }

type BankVerifyRequest struct {
	BankAccount string `json:"bank_account"`
	IFSC        string `json:"ifsc"`
	Name        string `json:"name,omitempty"`
	Phone       string `json:"phone,omitempty"`
}

type BankVerifyResponse struct {
	ReferenceID       json.RawMessage `json:"reference_id"`
	NameAtBank        string          `json:"name_at_bank"`
	BankName          string          `json:"bank_name"`
	City              string          `json:"city"`
	Branch            string          `json:"branch"`
	AccountStatus     string          `json:"account_status"`      // VALID | INVALID
	AccountStatusCode string          `json:"account_status_code"` // e.g. ACCOUNT_IS_VALID, INVALID_IFSC_FAIL
	NameMatchResult   string          `json:"name_match_result"`   // DIRECT_MATCH, GOOD_PARTIAL_MATCH, ...
}

func (r *BankVerifyResponse) Reference() string {
	return strings.Trim(string(r.ReferenceID), `"`)
}

type APIError struct {
	Status  int
	Code    string `json:"code"`
	Type    string `json:"type"`
	Message string `json:"message"`
}

func (e *APIError) Error() string {
	return fmt.Sprintf("cashfree: HTTP %d %s: %s", e.Status, e.Code, e.Message)
}

// IsInputError reports whether the request itself was rejected (bad account/IFSC),
// as opposed to auth, rate-limit or server-side failures.
func (e *APIError) IsInputError() bool {
	return e.Status == http.StatusBadRequest || e.Status == http.StatusUnprocessableEntity
}

func (c *Client) VerifyBankAccount(ctx context.Context, req BankVerifyRequest) (*BankVerifyResponse, error) {
	if c.mock {
		return mockVerify(req), nil
	}
	body, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost,
		c.baseURL+"/verification/bank-account/sync", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-client-id", c.clientID)
	httpReq.Header.Set("x-client-secret", c.secret)
	if c.apiVersion != "" {
		httpReq.Header.Set("x-api-version", c.apiVersion)
	}
	if c.publicKey != nil {
		sig, err := c.signature()
		if err != nil {
			return nil, err
		}
		httpReq.Header.Set("x-cf-signature", sig)
	}

	resp, err := c.http.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("cashfree request: %w", err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 300 {
		apiErr := &APIError{Status: resp.StatusCode}
		_ = json.Unmarshal(data, apiErr)
		if apiErr.Message == "" {
			apiErr.Message = http.StatusText(resp.StatusCode)
		}
		return nil, apiErr
	}
	var out BankVerifyResponse
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("cashfree: decode response: %w", err)
	}
	return &out, nil
}

// signature implements Cashfree's X-Cf-Signature: RSA-OAEP(SHA1) of "clientId.unixTimestamp".
func (c *Client) signature() (string, error) {
	msg := c.clientID + "." + strconv.FormatInt(time.Now().Unix(), 10)
	enc, err := rsa.EncryptOAEP(sha1.New(), rand.Reader, c.publicKey, []byte(msg), nil)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(enc), nil
}

// mockVerify simulates Cashfree locally. Accounts ending in 0000 are INVALID,
// accounts ending in 1111 return a name mismatch; everything else is VALID.
func mockVerify(req BankVerifyRequest) *BankVerifyResponse {
	res := &BankVerifyResponse{
		ReferenceID:       json.RawMessage(strconv.Quote("mock-" + strconv.FormatInt(time.Now().UnixNano(), 36))),
		NameAtBank:        strings.ToUpper(req.Name),
		BankName:          "MOCK BANK",
		Branch:            "SANDBOX BRANCH",
		City:              "BENGALURU",
		AccountStatus:     "VALID",
		AccountStatusCode: "ACCOUNT_IS_VALID",
		NameMatchResult:   "DIRECT_MATCH",
	}
	switch {
	case strings.HasSuffix(req.BankAccount, "0000"):
		res.AccountStatus, res.AccountStatusCode = "INVALID", "INVALID_ACCOUNT_FAIL"
		res.NameAtBank, res.NameMatchResult = "", ""
	case strings.HasSuffix(req.BankAccount, "1111"):
		res.NameAtBank, res.NameMatchResult = "SOMEONE ELSE", "NO_MATCH"
	}
	return res
}
