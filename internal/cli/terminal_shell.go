package cli

import (
	"io"
	"strings"

	tea "charm.land/bubbletea/v2"
	"github.com/rivo/uniseg"
)

type terminalTone uint8

const (
	toneNormal terminalTone = iota
	toneInfo
	toneSuccess
	toneWarning
	toneError
)

type terminalChrome struct {
	Version, Location, Model, Context          string
	Account, Effort, Permission, Usage, TaskID string
	Demo                                       bool
	Panel                                      bool
}

type terminalNotice struct {
	Text string
	Kind terminalTone
}

type terminalChromeMsg terminalChrome
type terminalNoticeMsg terminalNotice
type terminalComposerMsg terminalFrame
type terminalTranscriptMsg string
type terminalExitMsg struct{}

type terminalTheme uint8

const (
	themeUnknown terminalTheme = iota
	themeDark
	themeLight
)

type terminalShell struct {
	enabled         bool
	chrome          terminalChrome
	notice          terminalNotice
	composer        terminalFrame
	composerFocus   bool
	transcript      []transcriptRecord
	bytes           int
	dropped         bool
	nextID, replyID uint64
	replyLabel      string
	paused          bool
	anchor          transcriptAnchor
}

// Display history is deliberately bounded; durable task results remain in the
// app store. A cached wrapped index is the next step if larger in-memory history
// is needed. The current ceiling keeps each resize/repaint bounded to 64 KiB.
const shellTranscriptBytes = 64 * 1024
const shellTranscriptLines = 400

type shellBudget struct {
	header, body, notice, composer, upperRule, lowerRule, metadata, progress int
}

func terminalShellBudget(height, composerRows int, panel bool) shellBudget {
	height = max(1, height)
	b := shellBudget{}
	// At tiny sizes, keep an actionable editor and notice instead of clipping a
	// cursor below invisible chrome. Overlay confirmation uses the body budget.
	if height < 4 {
		b.composer = 1
		if height >= 2 {
			b.notice = 1
		}
		b.body = height - b.composer - b.notice
		return b
	}
	b.notice = 1 // reserve the same row when no notice is active
	if height >= 5 {
		b.metadata = 1
	}
	if height >= 7 {
		b.header = 1
	}
	if height >= 9 {
		b.upperRule = 1
		if !panel {
			b.lowerRule = 1
		}
	}
	if height >= 10 {
		b.header = 2
	}
	if height >= 14 {
		b.header = 3
	}
	if !panel && height >= 12 {
		b.metadata = 2
		b.progress = 1
	}
	if !panel && height >= 16 {
		b.metadata = 3
	}
	fixed := b.header + b.notice + b.upperRule + b.lowerRule + b.metadata + b.progress
	minimum := 2 // editor and its keyboard hint
	if panel {
		minimum = 1 // a panel has controls, not a pretend editable prompt
	}
	b.composer = min(max(minimum, composerRows), min(7, height-fixed-1))
	b.composer = max(1, b.composer)
	b.body = max(0, height-fixed-b.composer)
	return b
}

func (u *terminalUI) setChrome(chrome terminalChrome) error {
	if err := u.failure(); err != nil {
		return err
	}
	u.shellEnabled.Store(true)
	u.panelSurface.Store(chrome.Panel)
	u.program.Send(terminalChromeMsg(chrome))
	return u.failure()
}

func (u *terminalUI) paintComposer(frame terminalFrame) error {
	if err := u.failure(); err != nil {
		return err
	}
	u.composerRows.Store(int64(len(frame.Lines)))
	u.program.Send(terminalComposerMsg(frame))
	return u.failure()
}

func (u *terminalUI) notice(notice terminalNotice) error {
	// A final diagnostic must remain deliverable after input failure, just like
	// terminalWriter. The output worker owns the bounded delivery deadline.
	select {
	case <-u.done:
		return io.ErrClosedPipe
	default:
	}
	u.program.Send(terminalNoticeMsg(notice))
	return nil
}

func (u *terminalUI) composerSize() (int, int) {
	width, height := int(u.width.Load()), int(u.height.Load())
	if !u.shellEnabled.Load() {
		return u.size()
	}
	budget := terminalShellBudget(height, 7, u.panelSurface.Load())
	return width, max(1, budget.composer)
}

func terminalStyle(line terminalLine, width int, color bool, theme terminalTheme) string {
	text := clipCells(inlineText(line.Text), max(1, width-1))
	if !color || text == "" {
		return text
	}
	styledSpans := false
	for _, span := range line.Spans {
		styledSpans = styledSpans || span.Tone != toneNormal || span.Bold
	}
	if styledSpans && !line.Band {
		var out strings.Builder
		position := 0
		for _, span := range line.Spans {
			start, end := max(position, span.Start), min(cellWidth(text), span.End)
			if start >= end {
				continue
			}
			if start > position {
				out.WriteString(terminalStyle(terminalLine{Text: sliceTerminalCells(text, position, start), Dim: line.Dim}, start-position+1, color, theme))
			}
			out.WriteString(terminalStyle(terminalLine{Text: sliceTerminalCells(text, start, end), Tone: span.Tone, Bold: span.Bold, Dim: line.Dim}, end-start+1, color, theme))
			position = end
		}
		if position < cellWidth(text) {
			out.WriteString(terminalStyle(terminalLine{Text: sliceTerminalCells(text, position, cellWidth(text)), Dim: line.Dim}, cellWidth(text)-position+1, color, theme))
		}
		return out.String()
	}
	style := ""
	switch line.Tone {
	case toneInfo:
		style = "36"
	case toneSuccess:
		style = "32"
	case toneWarning:
		style = "33"
	case toneError:
		style = "31"
	}
	if theme != themeUnknown && line.Tone != toneNormal {
		// Use an observed terminal background when available. Otherwise ANSI
		// semantic colors defer to the user's palette; no background is forced.
		palette := [...]string{"", "89;194;255", "115;209;61", "255;209;102", "255;107;107"}
		if theme == themeLight {
			palette = [...]string{"", "0;94;168", "23;106;47", "138;88;0", "180;35;24"}
		}
		if line.Tone <= toneError {
			style = "38;2;" + palette[line.Tone]
		}
	}
	if line.Focused {
		style = "7;36"
	} else if style == "" && line.Dim {
		style = "2"
	}
	if line.Bold {
		if style != "" {
			style += ";"
		}
		style += "1"
	}
	if line.Band {
		// Pair forced backgrounds with readable foregrounds. NO_COLOR retains
		// the caption/gutter; unknown themes defer to their reverse palette.
		if theme == themeUnknown {
			if style == "" {
				style = "7"
			} else {
				style += ";7"
			}
		} else {
			background, foreground := "48;2;35;47;61", "38;2;230;237;243"
			if theme == themeLight {
				background, foreground = "48;2;229;237;245", "38;2;31;41;55"
			}
			if style == "" {
				style = foreground
			} else if line.Tone == toneNormal && !line.Focused {
				style = foreground + ";" + style
			}
			style += ";" + background
		}
		text += strings.Repeat(" ", max(0, width-1-cellWidth(text)))
	}
	if style == "" {
		return text
	}
	return "\x1b[" + style + "m" + text + "\x1b[0m"
}

func noticeLine(notice terminalNotice) terminalLine {
	if notice.Text == "" {
		return terminalLine{}
	}
	label := "Info"
	switch notice.Kind {
	case toneSuccess:
		label = "OK"
	case toneWarning:
		label = "Warning"
	case toneError:
		label = "Error"
	}
	return terminalLine{Text: "[" + label + "] " + notice.Text, Tone: notice.Kind}
}

func (s terminalShell) header(cat string, width, rows int) []terminalLine {
	if rows == 0 {
		return nil
	}
	brand := "UCLI " + s.chrome.Version
	withCat := strings.TrimRight(cat, " ") + " " + brand
	if cellWidth(withCat) < width {
		brand = withCat
	}
	if rows == 1 {
		return []terminalLine{{Text: brand, Tone: toneInfo}}
	}
	if rows == 2 {
		return []terminalLine{{Text: brand, Tone: toneInfo}, shellRule(width)}
	}
	navigation := partsLine(terminalPart{Text: "Chat", Tone: toneInfo, Bold: true}, terminalPart{Text: "   Sessions", Action: "/sessions", Tone: toneInfo}, terminalPart{Text: "   Connect", Action: "/login", Tone: toneInfo})
	if !s.composerFocus {
		navigation = terminalLine{Text: "[Back · Esc]", Action: "escape", Tone: toneInfo}
	}
	return []terminalLine{{Text: brand, Tone: toneInfo}, navigation, shellRule(width)}
}

func (s terminalShell) footerMetadata(width, rows int) []terminalLine {
	if rows <= 0 {
		return nil
	}
	if s.chrome.Panel {
		return []terminalLine{s.metadata(width)}
	}
	limit := max(1, width-1)
	usage := s.chrome.Usage
	if usage == "" {
		usage = "not reported"
	}
	effort := s.chrome.Effort
	if effort == "" {
		effort = "auto"
	}
	suffix := " · " + effort + " · Usage " + usage
	model := clipCells("Model "+inlineText(s.chrome.Model), max(1, limit-cellWidth(suffix)))
	lines := []terminalLine{partsLine(terminalPart{Text: model, Action: "/models", Tone: toneInfo, Bold: true}, terminalPart{Text: " · " + effort, Action: "/models"}, terminalPart{Text: " · Usage " + usage, Tone: toneWarning})}
	if rows >= 2 {
		lines = append(lines, terminalLine{Text: tailCells(inlineText(s.chrome.Location), limit), Dim: true})
	}
	if rows >= 3 {
		permission, tone := s.chrome.Permission, toneSuccess
		if permission == "" {
			permission = "read-only"
		}
		if permission != "read-only" {
			tone = toneWarning
		}
		account := s.chrome.Account
		if account == "" {
			account = "auto"
		}
		context := ""
		if !s.chrome.Demo {
			context = " · fresh native context"
		}
		lines = append(lines, partsLine(terminalPart{Text: permission, Action: "/permission", Tone: tone}, terminalPart{Text: context, Tone: toneWarning}, terminalPart{Text: " · Account " + clipCells(inlineText(account), max(1, limit-cellWidth(permission+context)-11)), Action: "/accounts"}))
		if s.chrome.Demo {
			line := lines[len(lines)-1]
			prefix := "DEMO · "
			for i := range line.Spans {
				line.Spans[i].Start += cellWidth(prefix)
				line.Spans[i].End += cellWidth(prefix)
			}
			line.Spans = append([]terminalSpan{{Start: 0, End: cellWidth(prefix), Tone: toneWarning, Bold: true}}, line.Spans...)
			line.Text = prefix + line.Text
			lines[len(lines)-1] = line
		}
	}
	return lines
}

func shellRule(width int) terminalLine {
	return terminalLine{Text: strings.Repeat("─", max(1, width-1)), Dim: true}
}

func (s terminalShell) metadata(width int) terminalLine {
	limit := max(1, width-1)
	location := inlineText(s.chrome.Location)
	if s.chrome.Panel {
		prefix := "Location "
		return terminalLine{Text: prefix + tailCells(location, max(1, limit-cellWidth(prefix))), Dim: true}
	}
	model := "Model " + inlineText(s.chrome.Model)
	// Reserve useful path suffixes before a long provider/model identifier.
	// The final renderer still clips this whole line at the trust boundary.
	pathWidth := min(cellWidth(location), max(1, limit/2))
	model = clipCells(model, max(1, limit-pathWidth-3))
	return terminalLine{Text: model + " · " + tailCells(location, max(1, limit-cellWidth(model)-3)), Dim: true}
}

func tailCells(text string, width int) string {
	if cellWidth(text) <= width {
		return text
	}
	positions := []int{0}
	g := uniseg.NewGraphemes(text)
	for g.Next() {
		_, end := g.Positions()
		positions = append(positions, end)
	}
	start, used := len(text), 0
	for i := len(positions) - 2; i >= 0; i-- {
		part := text[positions[i]:positions[i+1]]
		if used+cellWidth(part) > max(0, width-1) {
			break
		}
		start, used = positions[i], used+cellWidth(part)
	}
	return "…" + text[start:]
}

func wrapTerminalText(text string, width int) []terminalLine {
	text, width = inlineText(text), max(1, width)
	var rows []terminalLine
	var line strings.Builder
	used := 0
	g := uniseg.NewGraphemes(text)
	for g.Next() {
		part, cells := g.Str(), g.Width()
		if used+cells > width && line.Len() > 0 {
			rows = append(rows, terminalLine{Text: line.String()})
			line.Reset()
			used = 0
		}
		if cells > width {
			part, cells = "�", 1
		}
		line.WriteString(part)
		used += cells
	}
	rows = append(rows, terminalLine{Text: line.String()})
	return rows
}

// composerViewport preserves the hint on the final row and pans the editor
// around its cursor. Inactive overlays retain the exact composer text.
func composerViewport(frame terminalFrame, rows int, active, overlay bool) ([]terminalLine, int) {
	if rows <= 0 {
		return nil, -1
	}
	lines := frame.Lines
	if len(lines) == 0 {
		lines = []terminalLine{{Text: "> "}, {Text: "Tab actions", Dim: true}}
	}
	if !active && overlay && len(lines) > 1 {
		lines = append([]terminalLine(nil), lines...)
		lines[len(lines)-1] = terminalLine{Text: "Draft kept · finish this panel to edit", Dim: true}
	}
	if len(lines) <= rows {
		padding := rows - len(lines)
		out := make([]terminalLine, padding, rows)
		out = append(out, lines...)
		row := frame.CursorRow + padding
		if !active || frame.CursorRow < 0 {
			row = -1
		}
		return out, row
	}
	if rows == 1 {
		index := min(max(0, frame.CursorRow), len(lines)-1)
		row := -1
		if active && frame.CursorRow >= 0 {
			row = 0
		}
		return []terminalLine{lines[index]}, row
	}
	count := rows - 1
	start := min(max(0, frame.CursorRow-count+1), len(lines)-1-count)
	out := append([]terminalLine(nil), lines[start:start+count]...)
	out = append(out, lines[len(lines)-1])
	row := frame.CursorRow - start
	if !active || row < 0 || row >= count {
		row = -1
	}
	return out, row
}

func (m terminalModel) shellFrame(width, height int) terminalFrame {
	s := m.shell
	budget := terminalShellBudget(height, len(s.composer.Lines), s.chrome.Panel)
	lines := s.header(m.mascotHeader(), width, budget.header)
	if m.jobInspector && len(lines) >= 2 {
		lines[1] = terminalLine{Text: "[Back · Esc]", Action: "job:close", Tone: toneInfo}
	}
	if budget.progress > 0 {
		line, ok := m.progressLine(width)
		if !ok {
			line = terminalLine{Text: "Ready · your message stays below", Dim: true}
		}
		lines = append(lines, line)
	}
	var popup []terminalLine
	if s.composerFocus && !m.jobInspector {
		popup = completionLines(s.composer.Completion, s.composer.CompletionQuery, width, budget.body)
	}
	historyRows := budget.body - len(popup)
	body := s.history(m.fragment, width, historyRows)
	cursorRow, cursorCol := -1, 0
	if !s.composerFocus && len(m.frame.Lines) > 0 {
		body = m.frame.Lines[:min(len(m.frame.Lines), budget.body)]
		if m.frame.CursorRow >= 0 && m.frame.CursorRow < len(body) {
			cursorRow, cursorCol = budget.header+budget.progress+m.frame.CursorRow, m.frame.CursorCol
		}
	}
	if m.jobInspector {
		frame := m.inspectorFrame(width, budget.body)
		body = frame.Lines[:min(len(frame.Lines), budget.body)]
		cursorRow, cursorCol = -1, 0
	}
	lines = append(lines, body...)
	for len(lines) < budget.header+budget.progress+historyRows {
		lines = append(lines, terminalLine{})
	}
	lines = append(lines, popup...)
	if budget.notice > 0 {
		notice := m.mascotNotice(width)
		if m.mouseFeedback != "" {
			notice = terminalLine{Text: m.mouseFeedback, Tone: toneInfo}
		}
		if !m.interruptUntil.IsZero() {
			notice = m.interruptNotice(width)
		}
		lines = append(lines, notice)
	}
	if budget.upperRule > 0 {
		lines = append(lines, shellRule(width))
	}
	composer, row := composerViewport(s.composer, budget.composer, s.composerFocus, len(m.frame.Lines) > 0)
	if row >= 0 && !m.jobInspector {
		cursorRow, cursorCol = len(lines)+row, s.composer.CursorCol
	}
	var hint []terminalLine
	if !s.chrome.Panel && len(composer) > 1 {
		hint = composer[len(composer)-1:]
		composer = composer[:len(composer)-1]
	}
	lines = append(lines, composer...)
	if budget.lowerRule > 0 {
		lines = append(lines, shellRule(width))
	}
	if budget.metadata > 0 {
		lines = append(lines, s.footerMetadata(width, budget.metadata)...)
	}
	if s.composerFocus && !s.composer.Completion.Visible && len(hint) > 0 {
		hint[0] = shortcutsFooter(width)
	}
	lines = append(lines, hint...)
	return terminalFrame{Lines: lines, CursorRow: cursorRow, CursorCol: cursorCol}
}

func shortcutsFooter(width int) terminalLine {
	if width < 25 {
		return partsLine(terminalPart{Text: "← agents", Action: "/models", Tone: toneInfo}, terminalPart{Text: " · ", Tone: toneNormal}, terminalPart{Text: "? help", Action: "/shortcuts", Tone: toneInfo})
	}
	return partsLine(terminalPart{Text: "← agents", Action: "/models", Tone: toneInfo}, terminalPart{Text: " · ", Tone: toneNormal}, terminalPart{Text: "? shortcuts", Action: "/shortcuts", Tone: toneInfo})
}

func (m terminalModel) shellView(width, height int) tea.View {
	frame := m.shellFrame(width, height)
	lines := frame.Lines
	rendered := make([]string, len(lines))
	for i, line := range lines {
		rendered[i] = terminalStyle(line, width, m.color, m.theme)
	}
	view := tea.NewView(strings.Join(rendered, "\n"))
	view.AltScreen = true
	if m.mouseEnabled {
		view.MouseMode = tea.MouseModeCellMotion
	}
	if frame.CursorRow >= 0 && frame.CursorRow < height {
		view.Cursor = tea.NewCursor(min(max(0, frame.CursorCol), max(0, width-2)), frame.CursorRow)
	}
	return view
}
