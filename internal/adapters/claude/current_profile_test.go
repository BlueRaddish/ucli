package claude

import (
	"context"
	"testing"
)

func TestRequestValidationRetainsAllReviewedClaudeVersions(t *testing.T) {
	r := fixtureRequest(t, "complete", "read-only")
	for _, version := range []string{"2.1.299", "2.1.304", "2.1.323"} {
		r.Binding.Version = version
		if err := validateRequest(context.Background(), r, func(string) error { return nil }); err != nil {
			t.Errorf("reviewed version %s rejected before executable revalidation: %v", version, err)
		}
	}
	for _, version := range []string{"", "2.1.324", "future"} {
		r.Binding.Version = version
		if err := validateRequest(context.Background(), r, func(string) error { return nil }); err == nil {
			t.Errorf("unreviewed version %q admitted", version)
		}
	}
}
