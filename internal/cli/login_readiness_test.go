package cli

import (
	"bytes"
	"context"
	"strings"
	"testing"

	"ucli.local/ucli/internal/app"
	"ucli.local/ucli/internal/connections"
	"ucli.local/ucli/internal/core"
)

func TestLoginProviderRowsExposeSavedAccountAndAppStates(t *testing.T) {
	items := []connections.Connection{{ID: "PRIVATE_REFERENCE", Provider: "codex", AuthState: "authenticated", Compatibility: "unknown"}}
	rows := loginProviderRows(items)
	label := rows[0].label
	for _, want := range []string{"1 saved", "signed in at last check", "app check needed"} {
		if !strings.Contains(label, want) {
			t.Fatalf("connection entry hides saved state %q: %q", want, label)
		}
	}
	if strings.Contains(label, "PRIVATE_REFERENCE") || strings.Contains(label, "ready to send") {
		t.Fatal("provider hint exposed an identifier or promised live readiness")
	}
}

func TestLoginProviderChoiceReusesTheSavedProfile(t *testing.T) {
	cache := &loginCacheFixture{items: []connections.Connection{{ID: "opaque-profile", Provider: "codex", Label: "My account", AuthState: "authenticated"}}}
	var output bytes.Buffer
	o := newOutput(&output, &output, false, func() {})
	input := newLineInput(strings.NewReader("1\n"))
	defer close(input.stop)
	s := &session{out: o, input: input}
	id, err := s.chooseLoginProvider(context.Background(), cache)
	if err != nil || id != "opaque-profile" || cache.lists != 1 || cache.gets != 0 {
		t.Fatalf("provider choice lost saved native profile: %q %v", id, err)
	}
	if err := o.finish(); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(output.String(), "opaque-profile") {
		t.Fatal("the visible provider row exposed an internal reference")
	}
}

func TestModelReadinessLabelsKeepBlockedEntriesInspectable(t *testing.T) {
	for state, want := range map[string]string{
		"compatibility-unknown":    "app check needed",
		"sign-in-required":         "sign in required",
		"identity-changed":         "reconnect account",
		"catalog-refresh-required": "refresh model list",
		"native-unavailable":       "disabled in native CLI",
		"fixed-effort":             "fixed effort unsupported",
		"effort-unknown":           "effort not verified",
		"catalog-only":             "catalog only - no sending",
		"future-state":             "check connection",
	} {
		t.Run(state, func(t *testing.T) {
			model := core.Model{ID: "codex/synthetic", Label: "Synthetic", Runtime: "codex", Readiness: state}
			rows := modelChoices(app.ModelCatalog{Models: []core.Model{model}}, "codex")
			if rows[0].value != "info:codex/synthetic" || !strings.Contains(rows[0].label, want) || strings.Contains(rows[0].label, "not ready") {
				t.Fatalf("blocked reason was hidden or became a selection: %+v", rows[0])
			}
			// A future presentation label cannot promote an unavailable model.
			model.Readiness = "cached-ready"
			if modelChoices(app.ModelCatalog{Models: []core.Model{model}}, "codex")[0].value != "info:codex/synthetic" {
				t.Fatal("the presentation key overrode Available")
			}
		})
	}
}

func TestModelConnectionCheckReusesExactProfileWithoutBrowserSignIn(t *testing.T) {
	for _, auth := range []string{"authenticated", "signed-out", "unknown"} {
		t.Run(auth, func(t *testing.T) {
			item := connections.Connection{ID: "saved", Provider: "codex", Label: "Personal", Executable: "native-file", NativeHome: "selected-profile", HomeMode: "existing", AuthState: auth}
			fake := &fakeConnections{item: item}
			got, err := checkExistingConnection(context.Background(), fake, item.ID)
			want := connections.ConnectOptions{Provider: item.Provider, Label: item.Label, Executable: item.Executable, NativeHome: item.NativeHome, HomeMode: item.HomeMode}
			if err != nil || got.ID != item.ID || fake.options != want || fake.loginCalls != 0 {
				t.Fatalf("explicit model setup failed to recheck the exact saved profile: %+v %v", fake, err)
			}
		})
	}
	var calls int
	want := core.Problem("unsupported-native-build", "Synthetic unknown build", 3)
	fake := &fakeConnections{item: connections.Connection{ID: "saved", Provider: "codex"}, connect: func(context.Context) (connections.Connection, error) { calls++; return connections.Connection{}, want }}
	if _, err := checkExistingConnection(context.Background(), fake, "saved"); err != want || calls != 1 || fake.loginCalls != 0 {
		t.Fatal("an unsuccessful app check was hidden or started browser sign-in")
	}
}

func TestChosenLoginCheckHandlesSavedIDsAndPreservesProviderOptions(t *testing.T) {
	for _, tc := range []struct {
		name string
		p    invocation
		want connections.ConnectOptions
	}{
		{"saved-id", invocation{command: "login", id: "saved"}, connections.ConnectOptions{Provider: "codex", Label: "Personal", Executable: "native-file", NativeHome: "saved-profile", HomeMode: "existing"}},
		{"provider-options", invocation{command: "login", id: "codex", separate: true, connectionLabel: "New profile"}, connections.ConnectOptions{Provider: "codex", Label: "New profile", HomeMode: "separate"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			item := connections.Connection{ID: "saved", Provider: "codex", Label: "Personal", Executable: "native-file", NativeHome: "saved-profile", HomeMode: "existing", AuthState: "signed-out"}
			fake := &fakeConnections{item: item}
			var output bytes.Buffer
			o := newOutput(&output, &output, false, func() {})
			if err := applyChosenConnectionAction(context.Background(), fake, tc.p, "check", o, nil); err != nil {
				t.Fatal(err)
			}
			if err := o.finish(); err != nil {
				t.Fatal(err)
			}
			if fake.options != tc.want || fake.loginCalls != 0 || !strings.Contains(output.String(), "signed out at last check") {
				t.Fatalf("chooser action failed, lost options, or opened sign-in: %+v, output=%s", fake, output.String())
			}
		})
	}
}

func TestLoginMultipleSavedProfilesChooseAndBackWithoutNativeAction(t *testing.T) {
	for _, tc := range []struct{ name, input, want string }{
		{"second-profile", "2\n2\n", "opaque-second"},
		{"back-then-cancel-provider", "2\n0\n0\n", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cache := &loginCacheFixture{items: []connections.Connection{{ID: "opaque-first", Provider: "claude", Label: "First"}, {ID: "opaque-second", Provider: "claude", Label: "Second"}}}
			var output bytes.Buffer
			o := newOutput(&output, &output, false, func() {})
			input := newLineInput(strings.NewReader(tc.input))
			defer close(input.stop)
			pins := core.Selection{Model: "codex/example", Account: "pinned", Effort: "high", Permission: "read-only"}
			task := core.Task{ID: "untouched", Revision: 9, Draft: "Keep my composition"}
			s := &session{out: o, input: input, selection: pins, task: &task}
			got, err := s.chooseLoginProvider(context.Background(), cache)
			if err != nil || got != tc.want || cache.lists != 1 || cache.gets != 0 || s.selection != pins || task.Revision != 9 || task.Draft != "Keep my composition" {
				t.Fatalf("saved-profile navigation changed state or target: %q %v", got, err)
			}
			if err := o.finish(); err != nil {
				t.Fatal(err)
			}
			if tc.want == "" && strings.Count(output.String(), "Connect an account - saved status") != 2 {
				t.Fatal("Back skipped the provider list")
			}
		})
	}
}

func TestLoginHumanSummarySeparatesAppSupportAndModelList(t *testing.T) {
	var output bytes.Buffer
	o := newOutput(&output, &output, false, func() {})
	item := connections.Connection{ID: "synthetic", Label: "Personal", Provider: "codex", AuthState: "authenticated", Compatibility: "unknown", Models: []connections.Model{{ID: "native-example"}}}
	if err := showConnection(item, o); err != nil {
		t.Fatal(err)
	}
	if err := o.finish(); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"signed in at last check", "App support: not verified", "Models: 1 saved", "Signing in again"} {
		if !strings.Contains(output.String(), want) {
			t.Fatalf("completion hides %q: %s", want, output.String())
		}
	}
	// Presentation is still cache-only and requires no authentication methods.
	cache := &loginCacheFixture{items: []connections.Connection{item}}
	if _, err := cachedLoginPresentation(context.Background(), item.ID, cache); err != nil || cache.gets != 1 || cache.lists != 0 {
		t.Fatal("saved details no longer use the cache-only boundary")
	}
}
