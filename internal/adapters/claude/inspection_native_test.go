package claude

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"ucli.local/ucli/internal/adapters"
	"ucli.local/ucli/internal/core"
)

// This opt-in exercises the public inspection boundary, never sends a user
// message, and writes only categorical status and public build/catalog counts.
func TestNativeInspectionOptIn(t *testing.T) {
	exe := os.Getenv("UCLI_CLAUDE_INSPECT_EXE")
	if exe == "" {
		t.Skip("native account/catalog inspection requires explicit opt-in")
	}
	home, destination := os.Getenv("UCLI_CLAUDE_INSPECT_HOME"), os.Getenv("UCLI_CLAUDE_INSPECT_RECEIPT")
	if !filepath.IsAbs(exe) || !filepath.IsAbs(home) || !filepath.IsAbs(destination) {
		t.Fatal("explicit absolute inspection paths required")
	}
	if _, err := os.Stat(destination); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("fresh receipt path required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	start := time.Now()
	i, err := Inspect(ctx, adapters.NativeBinding{Runtime: "claude", Executable: exe, Home: home, HomeMode: "existing"})
	r := map[string]any{"user_turns": 0, "login_started": false, "passed": err == nil, "elapsed_ms": time.Since(start).Milliseconds()}
	if err == nil {
		r["native_version"], r["native_sha256"], r["auth_mode"] = i.Version, i.SHA256, i.AuthMode
		r["identity_confirmed"], r["model_count"] = i.Identity != "", len(i.Models)
	} else {
		r["error_code"] = "local_error"
		var p *core.Error
		if errors.As(err, &p) {
			r["error_code"], r["safe_reason"] = p.Code, p.Message
		}
	}
	raw, marshalErr := json.MarshalIndent(r, "", "  ")
	if marshalErr != nil {
		t.Fatal("inspection receipt serialization failed")
	}
	f, writeErr := os.OpenFile(destination, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if writeErr != nil {
		t.Fatal("inspection receipt could not be created")
	}
	_, writeErr = f.Write(append(raw, '\n'))
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		t.Fatal("inspection receipt could not be written")
	}
	if err != nil {
		t.Fatal("native inspection failed; inspect the sanitized receipt")
	}
}
