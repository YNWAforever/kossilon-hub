// Dedicated staging-only ClamAV sidecar for Kossilon E7.
//
// The container never writes submitted samples to disk. It receives bounded
// bytes over its private port, forwards them to the local clamd Unix socket
// using INSTREAM, and returns only a strict verdict object to the Durable Object.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	listenAddress           = ":8080"
	clamdBinary             = "/usr/sbin/clamd"
	clamdConfig             = "/etc/clamav/e7-clamd.conf"
	clamdSocket             = "/tmp/clamd.sock"
	databaseDirectory       = "/var/lib/clamav"
	maxInputBytes     int64 = 10 * 1024 * 1024
	maxResponseBytes        = 4096
	maxEngineBytes          = 120
	maxSignatureRunes       = 200
	scanTimeout             = 40 * time.Second
	startupTimeout          = 45 * time.Second
)

var referencePattern = regexp.MustCompile(
	`^e7-clamav-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`,
)

type scanResponse struct {
	Verdict     string `json:"verdict"`
	Signature   string `json:"signature,omitempty"`
	Engine      string `json:"engine"`
	InputSha256 string `json:"inputSha256"`
}

type signatureInfo struct {
	Name   string `json:"name"`
	Bytes  int64  `json:"bytes"`
	Sha256 string `json:"sha256"`
}

type handlerConfig struct {
	Engine        string
	Signatures    []signatureInfo
	MaxInputBytes int64
	Ping          func() error
	Scan          func([]byte) (scanResponse, error)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func validEngine(value string) bool {
	if value == "" || len(value) > maxEngineBytes || value != strings.TrimSpace(value) {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r > 0x7e {
			return false
		}
	}
	return true
}

func normalizeSignature(raw string) (string, error) {
	value := strings.ToValidUTF8(strings.TrimSpace(raw), "?")
	var b strings.Builder
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			r = '?'
		}
		b.WriteRune(r)
	}
	value = strings.TrimSpace(b.String())
	if value == "" {
		return "", errors.New("empty signature")
	}
	runes := []rune(value)
	if len(runes) > maxSignatureRunes {
		value = string(runes[:maxSignatureRunes])
	}
	return value, nil
}

func validateScanResponse(result scanResponse, expectedDigest string) error {
	if result.InputSha256 != expectedDigest || !validEngine(result.Engine) {
		return errors.New("provider identity mismatch")
	}
	switch result.Verdict {
	case "clean":
		if result.Signature != "" {
			return errors.New("clean verdict carried a signature")
		}
		return nil
	case "infected":
		signature, err := normalizeSignature(result.Signature)
		if err != nil || signature != result.Signature || len([]rune(signature)) > maxSignatureRunes {
			return errors.New("invalid detection signature")
		}
		return nil
	default:
		return errors.New("unknown verdict")
	}
}

func newHandler(cfg handlerConfig) http.Handler {
	if cfg.MaxInputBytes <= 0 {
		cfg.MaxInputBytes = maxInputBytes
	}
	if cfg.Signatures == nil {
		cfg.Signatures = []signatureInfo{}
	}
	scanHandler := func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method_not_allowed"})
			return
		}
		if r.Header.Get("Content-Type") != "application/octet-stream" {
			writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "invalid_content_type"})
			return
		}
		if !referencePattern.MatchString(r.Header.Get("X-Kossilon-Reference")) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_reference"})
			return
		}
		if r.ContentLength > cfg.MaxInputBytes {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "payload_too_large"})
			return
		}
		limited := http.MaxBytesReader(w, r.Body, cfg.MaxInputBytes)
		data, err := io.ReadAll(limited)
		if err != nil {
			var oversize *http.MaxBytesError
			if errors.As(err, &oversize) {
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "payload_too_large"})
			} else {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_body"})
			}
			return
		}
		if len(data) == 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "empty_body"})
			return
		}
		result, err := cfg.Scan(data)
		sum := sha256.Sum256(data)
		if err == nil {
			err = validateScanResponse(result, hex.EncodeToString(sum[:]))
		}
		if err != nil {
			// Never return a provider error string or accept its output as a verdict.
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scan_unavailable"})
			return
		}
		writeJSON(w, http.StatusOK, result)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method_not_allowed"})
			return
		}
		if err := cfg.Ping(); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "unavailable"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"status":        "ready",
			"engine":        cfg.Engine,
			"maxInputBytes": cfg.MaxInputBytes,
			"signatures":    cfg.Signatures,
		})
	})
	mux.HandleFunc("/scan", scanHandler)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not_found"})
	})
	return mux
}

func writeAll(conn net.Conn, data []byte) error {
	for len(data) > 0 {
		n, err := conn.Write(data)
		if err != nil {
			return err
		}
		data = data[n:]
	}
	return nil
}

func pingClamd(socketPath string, timeout time.Duration) error {
	conn, err := net.DialTimeout("unix", socketPath, timeout)
	if err != nil {
		return err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))
	if err := writeAll(conn, []byte("zPING\x00")); err != nil {
		return err
	}
	reply, err := io.ReadAll(io.LimitReader(conn, 64))
	if err != nil {
		return err
	}
	if strings.TrimRight(string(reply), "\x00\r\n") != "PONG" {
		return errors.New("unexpected PING response")
	}
	return nil
}

func scanStream(socketPath, engine string, data []byte, timeout time.Duration) (scanResponse, error) {
	if len(data) == 0 || len(data) > int(maxInputBytes) || !validEngine(engine) {
		return scanResponse{}, errors.New("invalid scan input")
	}
	conn, err := net.DialTimeout("unix", socketPath, timeout)
	if err != nil {
		return scanResponse{}, err
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(timeout)); err != nil {
		return scanResponse{}, err
	}
	if err := writeAll(conn, []byte("zINSTREAM\x00")); err != nil {
		return scanResponse{}, err
	}
	for offset := 0; offset < len(data); {
		end := offset + 64*1024
		if end > len(data) {
			end = len(data)
		}
		var length [4]byte
		binary.BigEndian.PutUint32(length[:], uint32(end-offset))
		if err := writeAll(conn, length[:]); err != nil {
			return scanResponse{}, err
		}
		if err := writeAll(conn, data[offset:end]); err != nil {
			return scanResponse{}, err
		}
		offset = end
	}
	if err := writeAll(conn, []byte{0, 0, 0, 0}); err != nil {
		return scanResponse{}, err
	}
	reply, err := io.ReadAll(io.LimitReader(conn, maxResponseBytes+1))
	if err != nil {
		return scanResponse{}, err
	}
	if len(reply) == 0 || len(reply) > maxResponseBytes {
		return scanResponse{}, errors.New("invalid daemon response size")
	}
	text := strings.TrimRight(string(reply), "\x00\r\n")
	if !strings.HasPrefix(text, "stream: ") {
		return scanResponse{}, errors.New("unexpected daemon response")
	}
	verdict := strings.TrimSpace(strings.TrimPrefix(text, "stream: "))
	sum := sha256.Sum256(data)
	result := scanResponse{Engine: engine, InputSha256: hex.EncodeToString(sum[:])}
	switch {
	case verdict == "OK":
		result.Verdict = "clean"
		return result, nil
	case strings.HasSuffix(verdict, " FOUND"):
		signature, err := normalizeSignature(strings.TrimSuffix(verdict, " FOUND"))
		if err != nil {
			return scanResponse{}, err
		}
		result.Verdict = "infected"
		result.Signature = signature
		return result, nil
	default:
		return scanResponse{}, errors.New("daemon did not return a verdict")
	}
}

func readEngine(ctx context.Context) (string, error) {
	commandCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	output, err := exec.CommandContext(commandCtx, clamdBinary, "--version").Output()
	if err != nil {
		return "", err
	}
	line := strings.TrimSpace(strings.SplitN(string(output), "\n", 2)[0])
	if !validEngine(line) {
		return "", errors.New("unexpected clamd version")
	}
	return line, nil
}

func describeSignatures(directory string) ([]signatureInfo, error) {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return nil, err
	}
	result := make([]signatureInfo, 0, len(entries))
	allowed := map[string]bool{".cvd": true, ".cld": true, ".ndb": true, ".hdb": true}
	for _, entry := range entries {
		if entry.IsDir() || !allowed[strings.ToLower(filepath.Ext(entry.Name()))] {
			continue
		}
		path := filepath.Join(directory, entry.Name())
		file, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		hasher := sha256.New()
		bytes, copyErr := io.Copy(hasher, file)
		closeErr := file.Close()
		if copyErr != nil {
			return nil, copyErr
		}
		if closeErr != nil {
			return nil, closeErr
		}
		result = append(result, signatureInfo{
			Name:   entry.Name(),
			Bytes:  bytes,
			Sha256: hex.EncodeToString(hasher.Sum(nil)),
		})
	}
	if len(result) == 0 {
		return nil, errors.New("no signatures found")
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Name < result[j].Name })
	return result, nil
}

type clamdProcess struct {
	cmd     *exec.Cmd
	done    chan struct{}
	waitErr error
	once    sync.Once
}

func launchClamd(configPath string) (*clamdProcess, error) {
	_ = os.Remove(clamdSocket)
	cmd := exec.Command(clamdBinary, "--foreground", "--config-file="+configPath)
	cmd.Stdout = io.Discard
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	process := &clamdProcess{cmd: cmd, done: make(chan struct{})}
	go func() {
		process.waitErr = cmd.Wait()
		close(process.done)
	}()
	return process, nil
}

func (process *clamdProcess) stop() {
	process.once.Do(func() {
		select {
		case <-process.done:
			return
		default:
			_ = process.cmd.Process.Signal(syscall.SIGTERM)
		}
		select {
		case <-process.done:
		case <-time.After(5 * time.Second):
			_ = process.cmd.Process.Kill()
			<-process.done
		}
	})
}

func waitForClamd(ctx context.Context, process *clamdProcess) error {
	deadline := time.NewTimer(startupTimeout)
	defer deadline.Stop()
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		if err := pingClamd(clamdSocket, 500*time.Millisecond); err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-process.done:
			if process.waitErr != nil {
				return process.waitErr
			}
			return errors.New("clamd exited before becoming ready")
		case <-deadline.C:
			return errors.New("clamd startup deadline exceeded")
		case <-ticker.C:
		}
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	engine, err := readEngine(ctx)
	if err != nil {
		return errors.New("engine version unavailable")
	}
	signatures, err := describeSignatures(databaseDirectory)
	if err != nil {
		return errors.New("signature snapshot unavailable")
	}
	process, err := launchClamd(clamdConfig)
	if err != nil {
		return errors.New("clamd launch failed")
	}
	if err := waitForClamd(ctx, process); err != nil {
		process.stop()
		return errors.New("clamd did not become ready")
	}
	defer process.stop()

	server := &http.Server{
		Addr: listenAddress,
		Handler: newHandler(handlerConfig{
			Engine:     engine,
			Signatures: signatures,
			Ping:       func() error { return pingClamd(clamdSocket, time.Second) },
			Scan:       func(data []byte) (scanResponse, error) { return scanStream(clamdSocket, engine, data, scanTimeout) },
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      50 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    8 * 1024,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
	serverErr := make(chan error, 1)
	go func() { serverErr <- server.ListenAndServe() }()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
		return nil
	case err := <-serverErr:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return errors.New("scanner listener stopped")
		}
		return nil
	case <-process.done:
		_ = server.Close()
		return errors.New("clamd stopped unexpectedly")
	}
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
}
