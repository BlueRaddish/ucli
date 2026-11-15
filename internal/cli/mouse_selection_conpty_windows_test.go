package cli

import (
	"context"
	"os"
	"strings"
	"testing"

	"ucli.local/ucli/internal/app"
	"ucli.local/ucli/internal/core"
)

// This consumes the real packaged entrypoint and its emitted mouse protocol.
// It does not operate the user's desktop selection or clipboard.
func TestPackagedConPTYMouseSelectionDefaultAndToggle(t *testing.T) {
	requireVisibleQA(t)
	binary := os.Getenv("UCLI_CONPTY_BINARY")
	if binary == "" {
		t.Skip("set UCLI_CONPTY_BINARY to a packaged Windows executable")
	}
	t.Setenv("TERM", "xterm-256color")
	home, cwd := t.TempDir(), t.TempDir()
	a, err := app.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	pins := core.Selection{Model: "demo/deep", Effort: "high", Account: "demo", Permission: "read-only"}
	seed, err := a.Draft(context.Background(), "", "Select this text without sending it", cwd, pins)
	if err != nil {
		t.Fatal(err)
	}
	p := startConPTYOptions(t, binary, home, cwd, false, "--no-motion", "--ascii", "--no-color")
	awaitShellFrame(t, p, p.resizes, "mouse-selection-default", func(f shellCapturedFrame) bool {
		return strings.Contains(strings.Join(f.Rows, "\n"), seed.Draft) && strings.Contains(f.Rows[len(f.Rows)-1], "? shortcuts")
	})
	if enabled, seen := capturedMouseReporting(p.snapshot()); enabled || seen {
		t.Fatal("packaged default enabled application mouse reporting and captures ordinary drag")
	}
	mark := p.send(t, "\x1bOQ") // F2: explicit opt-in to application clicks.
	p.awaitVisible(t, mark, "Mouse on")
	if enabled, _ := capturedMouseReporting(p.snapshot()); !enabled {
		t.Fatal("F2 did not enable native mouse reporting")
	}
	mark = p.send(t, "\x1b[<0;2;24M\x1b[<0;2;24m")
	p.awaitVisible(t, mark, "Choose a CLI")
	mark = p.send(t, "\x1b")
	p.awaitVisible(t, mark, "? shortcuts")
	mark = p.send(t, "\x1bOQ")
	p.awaitVisible(t, mark, "Mouse off")
	if enabled, _ := capturedMouseReporting(p.snapshot()); enabled {
		t.Fatal("F2 did not release native mouse reporting")
	}
	// Keyboard navigation still works after releasing mouse ownership.
	mark = p.send(t, "\x1bOP") // F1: shortcuts, even with a nonempty draft.
	p.awaitVisible(t, mark, "Shortcuts")
	mark = p.send(t, "\x1b")
	p.awaitVisible(t, mark, seed.Draft)
	p.send(t, "\x04")
	if code := p.wait(t); code != 0 {
		t.Fatalf("selection-mode EOF exit=%d", code)
	}
	if enabled, _ := capturedMouseReporting(p.snapshot()); enabled {
		t.Fatal("mouse reporting remained enabled after shutdown")
	}
	stored, attempts, err := a.Task(context.Background(), seed.ID)
	if err != nil || stored.Draft != seed.Draft || stored.Revision != seed.Revision || stored.Selection != pins || len(attempts) != 0 {
		t.Fatalf("mode changes/navigation mutated or submitted the saved draft: %+v attempts=%d err=%v", stored, len(attempts), err)
	}
	t.Log("Actual ConPTY protocol: selection-friendly startup, explicit F2 click navigation, release and keyboard parity; no desktop/clipboard selection claim")
}

// Track standard DEC mouse modes, including combined parameter sequences. SGR
// coordinate encoding alone (1006) does not take ownership of mouse gestures.
func capturedMouseReporting(raw string) (enabled, everEnabled bool) {
	modes := map[string]bool{}
	for _, sequence := range terminalCSI.FindAllString(raw, -1) {
		if !strings.HasPrefix(sequence, "\x1b[?") || len(sequence) < 5 {
			continue
		}
		final := sequence[len(sequence)-1]
		if final != 'h' && final != 'l' {
			continue
		}
		for _, mode := range strings.Split(sequence[3:len(sequence)-1], ";") {
			switch mode {
			case "1000", "1002", "1003":
				modes[mode] = final == 'h'
				everEnabled = everEnabled || final == 'h'
			}
		}
	}
	for _, active := range modes {
		enabled = enabled || active
	}
	return enabled, everEnabled
}

func TestCapturedMouseReportingTracksCombinedModesAndRestoration(t *testing.T) {
	for _, tc := range []struct {
		raw           string
		enabled, seen bool
	}{
		{"\x1b[?1006h", false, false},
		{"\x1b[?1002;1006h", true, true},
		{"\x1b[?1002h\x1b[?1002;1006l", false, true},
		{"\x1b[?1000;1003h\x1b[?1000l", true, true},
		{"literal 1002h\x1b[?1002l", false, false},
	} {
		if enabled, seen := capturedMouseReporting(tc.raw); enabled != tc.enabled || seen != tc.seen {
			t.Fatalf("protocol %q => enabled=%v seen=%v", tc.raw, enabled, seen)
		}
	}
}
