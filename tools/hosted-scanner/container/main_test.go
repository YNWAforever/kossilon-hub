package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const (
	testEngine    = "ClamAV 1.4.7/28210/Sun Dec 13 06:26:32 2026"
	testReference = "e7-clamav-00000000-0000-4000-8000-000000000001"
)

func testHandler(scan func([]byte) (scanResponse, error)) http.Handler {
	return newHandler(handlerConfig{
		Engine:        testEngine,
		MaxInputBytes: 1024,
		Ping:          func() error { return nil },
		Scan:          scan,
	})
}

func TestHealthReportsPinnedEngine(t *testing.T) {
	called := false
	handler := testHandler(func([]byte) (scanResponse, error) {
		called = true
		return scanResponse{}, errors.New("not expected")
	})
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/health", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d", response.Code)
	}
	var body map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body["status"] != "ready" || body["engine"] != testEngine {
		t.Fatalf("unexpected health: %v", body)
	}
	if called {
		t.Fatal("health must not scan")
	}
}

func TestBoundaryRejectsInvalidRequestsBeforeScanning(t *testing.T) {
	calls := 0
	handler := testHandler(func([]byte) (scanResponse, error) {
		calls++
		return scanResponse{}, errors.New("not expected")
	})
	validHeaders := map[string]string{
		"Content-Type":         "application/octet-stream",
		"X-Kossilon-Reference": testReference,
	}
	cases := []struct {
		name   string
		method string
		path   string
		body   string
		change func(http.Header)
		status int
	}{
		{"method", http.MethodGet, "/scan", "", func(http.Header) {}, 405},
		{"media", http.MethodPost, "/scan", "x", func(h http.Header) { h.Set("Content-Type", "text/plain") }, 415},
		{"reference", http.MethodPost, "/scan", "x", func(h http.Header) { h.Set("X-Kossilon-Reference", "../wrong") }, 400},
		{"missing reference", http.MethodPost, "/scan", "x", func(h http.Header) { h.Del("X-Kossilon-Reference") }, 400},
		{"empty", http.MethodPost, "/scan", "", func(http.Header) {}, 400},
		{"oversize", http.MethodPost, "/scan", strings.Repeat("x", 1025), func(http.Header) {}, 413},
		{"unknown route", http.MethodGet, "/other", "", func(http.Header) {}, 404},
		{"health method", http.MethodPost, "/health", "", func(http.Header) {}, 405},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			for key, value := range validHeaders {
				request.Header.Set(key, value)
			}
			tc.change(request.Header)
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != tc.status {
				t.Fatalf("status = %d, want %d", response.Code, tc.status)
			}
			if response.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("missing no-store")
			}
		})
	}
	if calls != 0 {
		t.Fatalf("scanned %d invalid requests", calls)
	}
}

func TestCleanAndDetectedScansReturnStrictJSON(t *testing.T) {
	payload := []byte("fictional-generated-clean-document")
	sum := sha256.Sum256(payload)
	digest := hex.EncodeToString(sum[:])
	for _, detected := range []bool{false, true} {
		handler := testHandler(func(got []byte) (scanResponse, error) {
			if string(got) != string(payload) {
				t.Fatal("scan received different bytes")
			}
			result := scanResponse{Verdict: "clean", Engine: testEngine, InputSha256: digest}
			if detected {
				result.Verdict = "infected"
				result.Signature = "E7.Fictional.Scanner.Test"
			}
			return result, nil
		})
		request := httptest.NewRequest(http.MethodPost, "/scan", strings.NewReader(string(payload)))
		request.Header.Set("Content-Type", "application/octet-stream")
		request.Header.Set("X-Kossilon-Reference", testReference)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", response.Code, response.Body.String())
		}
		var body map[string]string
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body["engine"] != testEngine || body["inputSha256"] != digest {
			t.Fatalf("unexpected provider evidence: %v", body)
		}
		if detected {
			if body["verdict"] != "infected" || body["signature"] != "E7.Fictional.Scanner.Test" {
				t.Fatalf("unexpected detection: %v", body)
			}
		} else if body["verdict"] != "clean" || body["signature"] != "" || body["reference"] != "" {
			t.Fatalf("unexpected clean result: %v", body)
		}
	}
}

func TestScanErrorsAndInvalidEngineResultsFailClosed(t *testing.T) {
	digest := strings.Repeat("a", 64)
	responses := []func([]byte) (scanResponse, error){
		func([]byte) (scanResponse, error) { return scanResponse{}, errors.New("private detail must not leak") },
		func([]byte) (scanResponse, error) {
			return scanResponse{Verdict: "clean", Engine: testEngine, InputSha256: "wrong"}, nil
		},
		func([]byte) (scanResponse, error) {
			return scanResponse{Verdict: "maybe", Engine: testEngine, InputSha256: digest}, nil
		},
		func([]byte) (scanResponse, error) {
			return scanResponse{Verdict: "infected", Signature: "\n", Engine: testEngine, InputSha256: digest}, nil
		},
		func([]byte) (scanResponse, error) {
			return scanResponse{Verdict: "infected", Signature: strings.Repeat("x", 201), Engine: testEngine, InputSha256: digest}, nil
		},
	}
	for index, scan := range responses {
		request := httptest.NewRequest(http.MethodPost, "/scan", strings.NewReader("payload"))
		request.Header.Set("Content-Type", "application/octet-stream")
		request.Header.Set("X-Kossilon-Reference", testReference)
		response := httptest.NewRecorder()
		testHandler(scan).ServeHTTP(response, request)
		if response.Code != http.StatusServiceUnavailable {
			t.Fatalf("case %d status = %d", index, response.Code)
		}
		if strings.Contains(response.Body.String(), "private detail") ||
			strings.Contains(response.Body.String(), testEngine) {
			t.Fatalf("case %d leaked provider detail: %s", index, response.Body.String())
		}
	}
}

func readInstream(conn net.Conn) ([]byte, error) {
	command := make([]byte, len("zINSTREAM\x00"))
	if _, err := io.ReadFull(conn, command); err != nil {
		return nil, err
	}
	if string(command) != "zINSTREAM\x00" {
		return nil, errors.New("unexpected command")
	}
	var payload []byte
	for {
		var length [4]byte
		if _, err := io.ReadFull(conn, length[:]); err != nil {
			return nil, err
		}
		n := int(length[0])<<24 | int(length[1])<<16 | int(length[2])<<8 | int(length[3])
		if n == 0 {
			return payload, nil
		}
		chunk := make([]byte, n)
		if _, err := io.ReadFull(conn, chunk); err != nil {
			return nil, err
		}
		payload = append(payload, chunk...)
	}
}

func TestInstreamProtocol(t *testing.T) {
	for _, tc := range []struct {
		name      string
		reply     string
		verdict   string
		signature string
		wantErr   bool
	}{
		{"clean", "stream: OK\x00", "clean", "", false},
		{"infected", "stream: E7.Fictional.Scanner.Test FOUND\x00", "infected", "E7.Fictional.Scanner.Test", false},
		{"error", "stream: UNKNOWN ERROR\x00", "", "", true},
		{"malformed", "not a stream response", "", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			socket := t.TempDir() + "/clamd.sock"
			listener, err := net.Listen("unix", socket)
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()
			payload := []byte("fictional bytes sent over private socket")
			received := make(chan []byte, 1)
			go func() {
				conn, err := listener.Accept()
				if err != nil {
					return
				}
				defer conn.Close()
				data, err := readInstream(conn)
				if err == nil {
					received <- data
				}
				_, _ = conn.Write([]byte(tc.reply))
			}()
			result, err := scanStream(socket, testEngine, payload, time.Second)
			if (err != nil) != tc.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tc.wantErr)
			}
			if !tc.wantErr {
				sum := sha256.Sum256(payload)
				if result.Verdict != tc.verdict || result.Signature != tc.signature ||
					result.Engine != testEngine || result.InputSha256 != hex.EncodeToString(sum[:]) {
					t.Fatalf("unexpected result: %+v", result)
				}
				if got := <-received; string(got) != string(payload) {
					t.Fatal("daemon did not receive exact bytes")
				}
			}
		})
	}
}

func TestInstreamTimeout(t *testing.T) {
	socket := t.TempDir() + "/clamd.sock"
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		conn, err := listener.Accept()
		if err == nil {
			defer conn.Close()
			time.Sleep(200 * time.Millisecond)
		}
	}()
	if _, err := scanStream(socket, testEngine, []byte("payload"), 40*time.Millisecond); err == nil {
		t.Fatal("expected timeout")
	}
}
