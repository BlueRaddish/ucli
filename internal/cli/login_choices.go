package cli

import (
	"context"
	"fmt"
	"strings"

	"ucli.local/ucli/internal/connections"
)

// Browsing can read saved metadata, but cannot check or change native sign-in.
type loginCache interface {
	List(context.Context) ([]connections.Connection, error)
	Get(context.Context, string) (connections.Connection, error)
}

type loginPresentation struct {
	provider, label, status, support, models, next, details string
}

func presentConnection(item connections.Connection) loginPresentation {
	view := loginPresentation{provider: item.Provider, label: inlineText(item.Label), status: authenticationLabel(item.AuthState)}
	view.support = "not checked"
	view.models = fmt.Sprintf("%d saved model names; this is not a live availability check", len(item.Models))
	if item.Compatibility == "reviewed" {
		view.support = "reviewed at last check"
		if item.Version != "" {
			view.support += " (" + providerName(item.Provider) + " " + inlineText(item.Version) + ")"
		}
	}
	switch item.AuthState {
	case "authenticated":
		view.next = "Choose a model in /models. Sign-in and compatibility are checked again before sending."
		if len(item.Models) == 0 && item.Provider != "github" {
			view.next = "Choose Use existing account to check this connection and refresh its model list. No browser sign-in is needed if the native client is already signed in."
		}
	case "signed-out":
		view.next = "Choose Sign in to follow the provider's browser or device steps."
	case "identity-changed":
		view.next = "The saved account no longer matches. Unlink this connection and reconnect the intended account."
	default:
		view.next = "Check the existing account first. A new sign-in may not be needed."
	}
	view.details = "UCLI uses the native client's sign-in. It does not copy credentials. Checking or signing in does not send an AI prompt."
	if item.Compatibility == "unknown" {
		view.status += "; app compatibility not verified"
		view.support = "not verified by this UCLI build"
		view.next = "Choose Use existing account to check this connection and refresh models. Signing in again does not fix an unsupported app version. If UCLI still reports an unreviewed build, use the native client until UCLI supports it."
		if item.AuthState == "identity-changed" {
			view.next = "The saved account no longer matches. Unlink this connection and reconnect the intended account."
		}
	}
	switch item.Provider {
	case "agy":
		view.status = "model list only; sign-in not verified"
		view.support = "catalog only; sending through UCLI is not implemented"
		view.next = fmt.Sprintf("%d model names saved. Sending tasks through AGY is not supported in UCLI.", len(item.Models))
		view.details = "Inspect reads Antigravity's model names only. Use Antigravity itself to sign in or run its models."
	case "github":
		view.support = "identity only; no AI models"
		view.models = "none; GitHub is an identity connection"
		view.next = "GitHub connects a local CLI identity only; it supplies no AI models."
		if item.AuthState == "signed-out" {
			view.next = "Choose Sign in for GitHub's browser or device steps. GitHub supplies no AI models."
		} else if item.AuthState == "identity-changed" {
			view.next = "The saved GitHub account changed. Unlink and reconnect the intended account; GitHub supplies no AI models."
		}
		view.details = "This uses the GitHub CLI's local sign-in. It does not create a hosted UCLI account or enable cloud sync."
	}
	return view
}

func loginProviderRows(items []connections.Connection) []choice {
	rows := []choice{
		{"codex", "Codex - ChatGPT account"},
		{"claude", "Claude Code - Claude account"},
		{"github", "GitHub - identity only, no AI models"},
		{"agy", "Antigravity (AGY) - model list only"},
	}
	for i := range rows {
		count := 0
		var single connections.Connection
		for _, item := range items {
			if item.Provider == rows[i].value {
				count++
				single = item
			}
		}
		if count != 0 {
			rows[i].label += fmt.Sprintf(" | %d saved", count)
			if count == 1 && single.Provider != "agy" {
				rows[i].label += " | " + authenticationLabel(single.AuthState)
				if single.Compatibility == "unknown" {
					rows[i].label += "; app check needed"
				}
			}
		} else {
			rows[i].label += " | not linked here"
		}
	}
	return rows
}

func connectionActionRows(provider string) []choice {
	if provider == "agy" {
		return []choice{
			{"check", "Inspect model names - read Antigravity's list; no sign-in or task"},
			{"details", "Details - what this connection can do"},
		}
	}
	return []choice{
		{"check", "Use existing account - check sign-in, app support and models; no browser"},
		{"login", "Sign in - follow " + providerName(provider) + " browser or device steps if needed"},
		{"details", "Details - what checking and signing in do"},
	}
}

func cachedLoginPresentation(ctx context.Context, identifier string, cache loginCache) (loginPresentation, error) {
	provider := nativeProvider(identifier)
	if provider == "" {
		if cache == nil {
			return loginPresentation{}, usageError("choose a provider or a saved connection")
		}
		item, err := cache.Get(ctx, identifier)
		if err != nil {
			return loginPresentation{}, err
		}
		return presentConnection(item), nil
	}
	view := presentConnection(connections.Connection{Provider: provider})
	view.status = "check an existing account or sign in"
	view.details += " Use existing account uses the account already signed in on this computer: it checks app support and refreshes models without starting browser sign-in. Sign in checks first, then starts browser or device steps only if needed. Your draft and model choices are kept."
	if provider == "agy" {
		view = presentConnection(connections.Connection{Provider: provider})
		view.next = "Inspect the native model list. Sending tasks through AGY is not supported in UCLI."
	}
	if cache != nil {
		items, err := cache.List(ctx)
		if err != nil {
			return loginPresentation{}, err
		}
		count := 0
		for _, item := range items {
			if item.Provider == provider {
				count++
			}
		}
		if count > 0 {
			view.details += fmt.Sprintf(" %d connections are saved for this provider. This action checks its current default account; it does not switch saved accounts.", count)
		}
	}
	return view, nil
}

func (s *session) chooseLoginProvider(ctx context.Context, caches ...loginCache) (string, error) {
	var items []connections.Connection
	if len(caches) != 0 && caches[0] != nil {
		var err error
		items, err = caches[0].List(ctx)
		if err != nil {
			return "", err
		}
	}
	for {
		provider, err := s.choose(ctx, "Connect an account - saved status, choose a provider", loginProviderRows(items))
		if err != nil || provider == "" {
			return provider, err
		}
		var matches []choice
		for _, item := range items {
			if item.Provider == provider {
				view := presentConnection(item)
				matches = append(matches, choice{item.ID, view.label + " - " + view.status})
			}
		}
		if len(matches) == 1 {
			return matches[0].value, nil
		}
		if len(matches) > 1 {
			matches = append(matches, choice{provider, "Use this computer's default account - check and link it"})
			target, err := s.choose(ctx, "Choose a saved "+providerName(provider)+" connection", matches)
			if err != nil {
				return "", err
			}
			if target == "" {
				continue // Back returns to providers without performing a check.
			}
			return target, nil
		}
		return provider, nil
	}
}

func (s *session) chooseConnectionAction(ctx context.Context, identifier string, caches ...loginCache) (string, error) {
	var cache loginCache
	if len(caches) != 0 {
		cache = caches[0]
	}
	view, err := cachedLoginPresentation(ctx, identifier, cache)
	if err != nil {
		return "", err
	}
	title := providerName(view.provider)
	if view.label != "" && view.label != title {
		title += " / " + view.label
	}
	title += " - " + view.status
	for {
		action, err := s.choose(ctx, title, connectionActionRows(view.provider))
		if err != nil || action != "details" {
			return action, err
		}
		detail := strings.Join([]string{view.status, "App support: " + view.support, "Models: " + view.models, view.next, view.details, "Saved status is not a live check. Native sign-in is unchanged until you choose an action."}, "\n\n")
		if s.terminal != nil {
			_, err = modelDetails(ctx, s.terminal, providerName(view.provider)+" connection details", detail, false)
		} else {
			err = s.out.text(detail + "\n")
		}
		if err != nil {
			return "", err
		}
	}
}
