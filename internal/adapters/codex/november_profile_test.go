package codex

import (
	"runtime"
	"strings"
	"testing"

	"ucli.local/ucli/internal/adapters"
)

func TestNovemberProfileKeepsStartupAndToolDiscoveryClosed(t *testing.T) {
	b := adapters.NativeBinding{SHA256: "6f65c42e3769209976cce097a400720b5d877e1d24ec8bb6272bf0f02d5e0fd7", HomeMode: "existing"}
	guards := []string{"async_compaction", "plugin_discovery_prefetch", "mcp_connection_sharing", "mcp_tool_list_changed", "apps_early_resource_discovery", "runtime_agent_instances", "wake_on_agent_messages", "subagent_thread_environments", "incremental_tools", "deferred_tool_world_state", "prediction_preserve_parent_tools"}
	for _, permission := range []string{"read-only", "sandbox"} {
		args := strings.Join(boundNativeArgs("scratch", permission, b), " ")
		c := nativeConfigFixture(permission)
		features := c["features"].(map[string]any)
		for _, key := range guards {
			if !strings.Contains(args, "features."+key+"=false") {
				t.Errorf("missing %s startup override", key)
			}
			features[key] = false
		}
		if !safeBoundNativeConfig(objectFields(mustJSON(c)), permission, b) {
			t.Fatal("guarded reviewed configuration refused")
		}
		for _, key := range guards {
			for _, bad := range []any{true, nil, "false"} {
				features[key] = bad
				if safeBoundNativeConfig(objectFields(mustJSON(c)), permission, b) {
					t.Errorf("%s accepted malformed/enabled %v", key, bad)
				}
			}
			delete(features, key)
			if safeBoundNativeConfig(objectFields(mustJSON(c)), permission, b) {
				t.Errorf("%s missing guard accepted", key)
			}
			features[key] = false
		}
	}
}

func TestUnreviewedBuildExplainsCompatibilityWithoutPrivateBinding(t *testing.T) {
	b := adapters.NativeBinding{Runtime: "codex", Version: "codex-cli 9.8.7", SHA256: "private-digest", Executable: "private-path", Identity: "private-identity"}
	err := validateBinding(b, false)
	if err == nil {
		t.Fatal("unreviewed profile accepted")
	}
	for _, want := range []string{"9.8.7", runtime.GOOS + "/" + runtime.GOARCH, "not a sign-out", "native Codex"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("missing compatibility explanation %q: %v", want, err)
		}
	}
	if strings.Contains(err.Error(), "private-") {
		t.Fatal("private binding leaked")
	}
	b.Version = "SECRET\nversion"
	if e := validateBinding(b, false); e == nil || strings.Contains(e.Error(), "SECRET") {
		t.Fatal("unvalidated version was reflected")
	}
}
