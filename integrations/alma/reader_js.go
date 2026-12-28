//go:build js && wasm

// This file joins Alma's internal/app via a Go overlay. Only the display
// projection crosses into the reader. Never connect an Alma server here.
package app

import (
	"encoding/json"
	"errors"
	"strconv"

	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/yetone/alma/desktop-native/internal/api"
	"github.com/yetone/alma/desktop-native/internal/i18n"
)

type reading struct {
	Language string
	Rows     []struct {
		Role, Text, CreatedAt string
	}
}

// TianshuReader renders a bounded snapshot using Alma's own thread state,
// virtual list, user bubbles, day dividers and Markdown renderer.
func (a *App) TianshuReader(data []byte, painted func(int, bool)) (func(*ui.Context), error) {
	var input reading
	if err := json.Unmarshal(data, &input); err != nil || len(input.Rows) == 0 {
		return nil, errors.New("empty reading")
	}
	i18n.SetLanguage(input.Language)
	a.current = "reading"
	ts := a.state(a.current)
	ts.raiseEntryFence()
	stamp := ts.nextFetchStamp()
	snapshot := &api.ThreadWithMessages{Thread: api.Thread{ID: a.current}}
	for index, row := range input.Rows {
		if row.Role != "assistant" && row.Role != "user" {
			return nil, errors.New("unexpected role")
		}
		id := strconv.Itoa(index + 1)
		snapshot.Messages = append(snapshot.Messages, api.Message{
			ID: id, ThreadID: a.current, Timestamp: row.CreatedAt, CreatedAt: row.CreatedAt, UpdatedAt: row.CreatedAt,
			Message: api.UIMessage{ID: id, Role: row.Role, Parts: []api.Part{{Type: "text", Text: row.Text, State: "done"}}},
		})
	}
	a.applySnapshot(ts, snapshot, stamp)
	if ts.data == nil || len(ts.data.Messages) != len(input.Rows) {
		return nil, errors.New("incomplete reading")
	}
	rows := ts.data.Messages
	ready, dark := false, false
	return func(c *ui.Context) {
		p := canvasPalette(a.palette(c))
		md := &a.msgMarkdown(p).prose
		md.OnLink = func(string) {}
		md.OnLinkClick = func(string, ui.Modifiers) bool { return true }
		md.LoadImage = nil
		md.Block = nil
		md.Around = nil
		ui.Box(c).Fill().Background(p.Background).Children(func() {
			ui.List(c, &ts.list, len(rows), func(i int) {
				item := &rows[i]
				ui.Column(c).Padding(0, 20, 20, 20).Children(func() {
					a.msgDayDivider(c, p, rows, i)
					if item.Role() == "user" {
						ui.Column(c).AlignItems(ui.End).Children(func() {
							a.mzUserBubble(c, p, ts, item)
						})
					} else {
						ui.Column(c).Padding(0, 13).Children(func() {
							markdown.View(c, messageText(item), md)
						})
					}
				})
			}).Fill().Padding(12, 0).Justify(ui.Start)
			a.cvScrollButton(c, p, ts)
		})
		if !ready || dark != p.Dark {
			ready, dark = true, p.Dark
			painted(len(rows), dark)
		}
	}, nil
}
