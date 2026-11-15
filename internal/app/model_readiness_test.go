package app

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"ucli.local/ucli/internal/connections"
	"ucli.local/ucli/internal/core"
)

func readinessFixture() connections.Connection {
	return connections.Connection{
		ID: "synthetic-account", Provider: "claude", AuthState: "authenticated", AuthMode: "claude.ai",
		Identity: strings.Repeat("a", 64), SHA256: strings.Repeat("b", 64), Compatibility: "reviewed", ObservedAt: time.Now().UTC(),
		Models: []connections.Model{{ID: "synthetic", Name: "Synthetic model", ResolvedID: "synthetic-wire", EffortState: "supported", Efforts: []string{"low", "high"}, Default: true}},
	}
}

func TestModelReadinessSeparatesAccountCompatibilityAndCapabilities(t *testing.T) {
	for _, tc := range []struct {
		name      string
		change    func(*connections.Connection)
		readiness string
		available bool
	}{
		{"ready", func(c *connections.Connection) {}, "cached-ready", true},
		{"legacy-no-review-field", func(c *connections.Connection) { c.Compatibility = "" }, "cached-ready", true},
		{"signed-out", func(c *connections.Connection) { c.AuthState, c.AuthMode = "signed-out", "none" }, "sign-in-required", false},
		{"unknown-sign-in", func(c *connections.Connection) { c.AuthState = "unknown" }, "check-required", false},
		{"changed-account", func(c *connections.Connection) { c.AuthState = "identity-changed" }, "identity-changed", false},
		{"unknown-build-signed-in", func(c *connections.Connection) { c.Compatibility = "unknown" }, "compatibility-unknown", false},
		{"unknown-build-signed-out", func(c *connections.Connection) { c.Compatibility, c.AuthState = "unknown", "signed-out" }, "compatibility-unknown", false},
		{"changed-account-and-build", func(c *connections.Connection) { c.Compatibility, c.AuthState = "unknown", "identity-changed" }, "identity-changed", false},
		{"missing-account-pin", func(c *connections.Connection) { c.Identity = "" }, "check-required", false},
		{"missing-build-pin", func(c *connections.Connection) { c.SHA256 = "" }, "check-required", false},
		{"unsupported-auth-mode", func(c *connections.Connection) { c.AuthMode = "api-key" }, "check-required", false},
		{"unresolved-model", func(c *connections.Connection) { c.Models[0].ResolvedID = "" }, "catalog-refresh-required", false},
		{"native-disabled", func(c *connections.Connection) { c.Models[0].Unavailable = true }, "native-unavailable", false},
		{"fixed-effort", func(c *connections.Connection) { c.Models[0].EffortState = "unsupported" }, "fixed-effort", false},
		{"unknown-effort", func(c *connections.Connection) { c.Models[0].EffortState = "unknown" }, "effort-unknown", false},
		{"missing-efforts", func(c *connections.Connection) { c.Models[0].Efforts = nil }, "effort-unknown", false},
		{"unmapped-effort", func(c *connections.Connection) { c.Models[0].Efforts = []string{"future"} }, "effort-unknown", false},
		{"catalog-only", func(c *connections.Connection) { c.Provider, c.Compatibility = "agy", "unknown" }, "catalog-only", false},
		{"codex-catalog", func(c *connections.Connection) {
			c.Provider, c.AuthMode = "codex", "chatgpt"
			c.Models[0].ResolvedID, c.Models[0].EffortState = "", ""
		}, "cached-ready", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := readinessFixture()
			tc.change(&c)
			before, _ := json.Marshal(c)
			models := nativeCatalogModels([]connections.Connection{c})
			if len(models) != 1 || models[0].Readiness != tc.readiness || models[0].Available != tc.available || models[0].Reason == "" {
				t.Fatalf("incorrect cache presentation: %+v", models)
			}
			after, _ := json.Marshal(c)
			if string(before) != string(after) {
				t.Fatal("catalog presentation mutated the account or capability evidence")
			}
			selection := core.Defaults()
			selection.Account, selection.Model = c.ID, c.Provider+"/synthetic"
			_, _, _, err := planNativeRoute(core.Workspace{ID: "synthetic-workspace", Root: "root", Dir: "root"}, selection, []connections.Connection{c}, time.Now().UTC())
			if (err == nil) != tc.available {
				t.Fatalf("presentation changed admission: available=%t err=%v", tc.available, err)
			}
		})
	}
}

func TestModelReadinessKeepsExistingRouteRestrictionReasons(t *testing.T) {
	for _, tc := range []struct {
		change func(*connections.Connection)
		reason string
	}{
		{func(c *connections.Connection) { c.Compatibility = "unknown" }, "Native executable or catalog compatibility is unknown. Cached model and account references were kept; execution requires review."},
		{func(c *connections.Connection) { c.Models[0].Unavailable = true }, "The native CLI marks this model unavailable. No entitlement or quota is inferred from its listing."},
		{func(c *connections.Connection) { c.Models[0].ResolvedID = "" }, "Native model resolution is unverified. Refresh its catalog before using this model; no alias prefix is assumed."},
		{func(c *connections.Connection) { c.Models[0].EffortState = "unsupported" }, "This model reports fixed effort. UCLI currently requires a model with explicit effort choices; no effort setting was invented."},
		{func(c *connections.Connection) { c.Models[0].EffortState = "unknown" }, "Native effort capabilities are unknown or not mapped. Refresh its catalog; explicit effort will not be lowered."},
	} {
		c := readinessFixture()
		tc.change(&c)
		if got := nativeModelLimitation(c, c.Models[0]); got != tc.reason {
			t.Fatalf("route restriction changed: %q", got)
		}
	}
}

func TestModelReadinessDoesNotInventCatalogAgeAdmission(t *testing.T) {
	c := readinessFixture()
	c.ObservedAt = time.Now().UTC().Add(-48 * time.Hour)
	models := nativeCatalogModels([]connections.Connection{c})
	if len(models) != 1 || !models[0].Available || models[0].Readiness != "cached-ready" {
		t.Fatal("browsing added an age gate", models)
	}
	selection := core.Defaults()
	selection.Account = c.ID
	_, _, _, err := planNativeRoute(core.Workspace{ID: "synthetic-workspace", Root: "root", Dir: "root"}, selection, []connections.Connection{c}, time.Now().UTC())
	var problem *core.Error
	if !errors.As(err, &problem) || problem.Code != "native_catalog_stale" {
		t.Fatalf("cached-ready bypassed the existing auto-route freshness gate: %v", err)
	}
	// Existing explicit pins do not explore a stale catalog automatically. This
	// presentation change must not add a new age refusal to that admitted path.
	selection.Model = "claude/synthetic"
	if _, _, _, err := planNativeRoute(core.Workspace{ID: "synthetic-workspace", Root: "root", Dir: "root"}, selection, []connections.Connection{c}, time.Now().UTC()); err != nil {
		t.Fatalf("presentation added an explicit-pin age gate: %v", err)
	}
}

func TestModelReadinessAggregatesWithoutRebindingPinnedAccount(t *testing.T) {
	ready := readinessFixture()
	signedOut := readinessFixture()
	signedOut.ID, signedOut.AuthState = "signed-out-account", "signed-out"
	unknownBuild := readinessFixture()
	unknownBuild.ID, unknownBuild.Compatibility = "unknown-build-account", "unknown"
	for _, pair := range [][]connections.Connection{{signedOut, unknownBuild}, {unknownBuild, signedOut}} {
		models := nativeCatalogModels(pair)
		if len(models) != 1 || models[0].Available || models[0].Readiness != "sign-in-required" {
			t.Fatalf("duplicate recovery changed with source order: %+v", models)
		}
	}
	for _, items := range [][]connections.Connection{{signedOut, unknownBuild, ready}, {ready, unknownBuild, signedOut}} {
		models := nativeCatalogModels(items)
		if len(models) != 1 || !models[0].Available || models[0].Readiness != "cached-ready" {
			t.Fatalf("an unavailable source hid a usable source: %+v", models)
		}
		selection := core.Defaults()
		selection.Model, selection.Account = "claude/synthetic", unknownBuild.ID
		_, _, _, err := planNativeRoute(core.Workspace{ID: "synthetic-workspace", Root: "root", Dir: "root"}, selection, items, time.Now().UTC())
		if err == nil {
			t.Fatal("aggregate-ready silently substituted another pinned account")
		}
	}
}

func TestModelReadinessJSONIsAdditiveAndOptional(t *testing.T) {
	legacy := core.Model{ID: "synthetic", Available: false}
	encoded, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	var oldFields map[string]any
	if err := json.Unmarshal(encoded, &oldFields); err != nil {
		t.Fatal(err)
	}
	if _, exists := oldFields["readiness"]; exists {
		t.Fatal("empty presentation field changed legacy JSON")
	}
	legacy.Readiness = "check-required"
	encoded, err = json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	var newFields map[string]any
	if err := json.Unmarshal(encoded, &newFields); err != nil {
		t.Fatal(err)
	}
	if newFields["readiness"] != "check-required" {
		t.Fatal("missing machine-readable readiness")
	}
	delete(newFields, "readiness")
	if !reflect.DeepEqual(oldFields, newFields) {
		t.Fatal("existing catalog fields changed")
	}
}
