package cli

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
)

func TestTerminalMouseSelectionDefaultAndExplicitToggle(t *testing.T) {
	u, p := shellHarness(t, 80, 24, false)
	composer := terminalFrame{Lines: []terminalLine{{Text: "> Keep this draft"}, {Text: composerHint(80)}}, CursorRow: 0, CursorCol: 7}
	if err := u.paintComposer(composer); err != nil {
		t.Fatal(err)
	}
	if p.model.View().MouseMode != tea.MouseModeNone {
		t.Fatal("ordinary drag is captured by default instead of left to the terminal")
	}
	p.Send(tea.MouseClickMsg{X: 1, Y: 23, Button: tea.MouseLeft})
	p.Send(tea.MouseWheelMsg{Button: tea.MouseWheelUp})
	if len(u.events) != 0 || p.model.shell.paused {
		t.Fatal("selection mode still handles application pointer input")
	}
	p.Send(tea.KeyPressMsg{Code: tea.KeyF2})
	if p.model.View().MouseMode != tea.MouseModeCellMotion || !strings.Contains(p.model.View().Content, "Mouse on") {
		t.Fatal("F2 did not visibly enable explicit click navigation")
	}
	p.Send(tea.MouseClickMsg{X: 1, Y: 23, Button: tea.MouseLeft, Mod: tea.ModShift})
	if len(u.events) != 0 {
		t.Fatal("Shift-selection activated a control in click mode")
	}
	p.Send(tea.MouseClickMsg{X: 1, Y: 23, Button: tea.MouseLeft})
	e, err := u.next(context.Background())
	if err != nil || e.kind != keyAction || e.text != "/models" {
		t.Fatalf("explicit mouse mode lost the existing keyboard-equivalent action: %+v %v", e, err)
	}
	p.Send(tea.KeyPressMsg{Code: tea.KeyF2})
	if p.model.View().MouseMode != tea.MouseModeNone || !strings.Contains(p.model.View().Content, "Mouse off") {
		t.Fatal("F2 did not visibly return control to terminal selection")
	}
	p.Send(tea.MouseClickMsg{X: 1, Y: 23, Button: tea.MouseLeft})
	if len(u.events) != 0 || p.model.shell.composer.Lines[0].Text != composer.Lines[0].Text || p.model.shell.composer.CursorCol != composer.CursorCol {
		t.Fatal("mouse toggling or a later click changed the draft, caret, or queued an action")
	}
}

func TestTerminalMouseFlagsExplicitAndUnambiguous(t *testing.T) {
	for _, args := range [][]string{{"--mouse"}, {"--no-mouse"}, {"--mouse", "--no-color"}, {"workflow", "view", "plan.json", "--mouse"}} {
		if _, err := parse(args); err != nil {
			t.Fatalf("valid mouse mode %v rejected: %v", args, err)
		}
	}
	for _, args := range [][]string{{"--mouse", "--no-mouse"}, {"--no-mouse", "--mouse"}} {
		if _, err := parse(args); err == nil {
			t.Fatalf("conflicting mouse modes accepted: %v", args)
		}
	}
	for _, tc := range []struct {
		args []string
		want bool
	}{
		{nil, false},
		{[]string{"--mouse"}, true},
		{[]string{"--no-mouse"}, false},
		{[]string{"--mouse", "--no-color", "--no-motion"}, true},
	} {
		p, err := parse(tc.args)
		if err != nil {
			t.Fatal(err)
		}
		options := terminalOptionsFor(p)
		if got := options.Mouse && !options.NoMouse; got != tc.want {
			t.Fatalf("initial mouse option for %v=%v, want %v", tc.args, got, tc.want)
		}
	}
}

func TestTerminalMouseFeedbackKeepsDiagnosticMenuAndInterruptSafety(t *testing.T) {
	u, p := shellHarness(t, 40, 12, false)
	diagnostic := terminalNotice{Text: "Original failure remains available", Kind: toneError}
	_ = u.notice(diagnostic)
	panel := terminalFrame{Lines: []terminalLine{{Text: "A focused choice", Focused: true}}, CursorRow: 0, CursorCol: 2}
	_ = u.paint(panel)
	p.model.confirmInterrupt(time.Now())
	p.Send(tea.KeyPressMsg{Code: tea.KeyF2})
	if !p.model.interruptUntil.IsZero() || p.model.shell.notice != diagnostic || p.model.frame.Lines[0].Text != panel.Lines[0].Text || p.model.frame.CursorCol != panel.CursorCol || len(u.events) != 0 {
		t.Fatal("F2 armed an exit, discarded a diagnostic, changed focus, or reached the input queue")
	}
	if !strings.Contains(p.model.View().Content, "Mouse on") {
		t.Fatal("narrow terminal lost visible mode feedback")
	}
	p.Send(tea.KeyPressMsg{Code: tea.KeyEscape})
	if p.model.mouseFeedback != "" || p.model.shell.notice != diagnostic || !strings.Contains(p.model.View().Content, "Original failure") {
		t.Fatal("the next key did not restore the retained diagnostic")
	}
	e, err := u.next(context.Background())
	if err != nil || e.kind != keyEscape {
		t.Fatal("mode feedback intercepted Escape navigation")
	}
	p.Send(tea.KeyPressMsg{Code: tea.KeyF2})
	_ = u.notice(terminalNotice{Text: "New status", Kind: toneInfo})
	if p.model.mouseFeedback != "" || !strings.Contains(p.model.View().Content, "New status") {
		t.Fatal("mode feedback hid a subsequent operation status")
	}
}

func TestTerminalMouseHelpIsStateFreeAndJSONUnstyled(t *testing.T) {
	home := filepath.Join(t.TempDir(), "unopened")
	var out, errOut bytes.Buffer
	code := Run(context.Background(), []string{"--mouse", "--help", "--home", home}, strings.NewReader(""), &out, &errOut)
	if code != 0 || !strings.Contains(out.String(), "--mouse") || !strings.Contains(out.String(), "text selection") {
		t.Fatalf("mouse help missing: code=%d out=%q err=%q", code, out.String(), errOut.String())
	}
	if _, err := os.Stat(home); !os.IsNotExist(err) {
		t.Fatalf("help opened local state: %v", err)
	}
	out.Reset()
	errOut.Reset()
	code = Run(context.Background(), []string{"--mouse", "--json", "--version", "--home", home}, strings.NewReader(""), &out, &errOut)
	if code != 0 || !strings.Contains(out.String(), `"type":"version"`) || strings.Contains(out.String(), "\x1b") || errOut.Len() != 0 {
		t.Fatalf("mouse option changed scripted output: code=%d out=%q err=%q", code, out.String(), errOut.String())
	}
}
