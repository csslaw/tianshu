//go:build !js

// Compiled beside Alma's internal/app by -overlay. Only synthetic controls
// are drawn here. Never start an Alma app, read user settings or connect.
package app

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"

	"github.com/egoist/mygo/ui"
	"github.com/yetone/alma/desktop-native/internal/theme"
)

func tsColors(p *theme.Palette) map[string]string {
	pane := canvasPalette(p)
	result := make(map[string]string)
	for name, c := range map[string]ui.Color{
		"canvas": pane.Background, "user": pane.ChatUserBg, "user-fg": pane.ChatUserFg,
		"sidebar": p.Sidebar, "row": p.RowFg, "row-hover": sbHoverFill(p), "row-selected": p.SidebarAccent,
		"control": mgCtlFg(p), "rule": lineSoft(p), "border": p.Border, "panel": p.Card,
		"code": pane.CodeBlockBg, "code-edge": pane.CodeBlockEdge, "hover": p.Muted,
		"muted-fg": p.MutedForeground, "ink": p.Foreground, "selection": p.Sel,
	} {
		if c.A != 255 {
			panic("review Alma color: " + name)
		}
		result[name] = fmt.Sprintf("#%02x%02x%02x", c.R, c.G, c.B)
	}
	return result
}

// Measure the real title strip over its entire width range. No Alma tab
// labels, IDs, handlers, shortcuts or plugin configuration leave this build.
func tsStrip(a *App) []int {
	artStates[a] = &artState{railPinned: true, mentionsVisible: true, agentsVisible: true, boardVisible: true, legionVisible: true}
	defer delete(artStates, a)
	room := 0
	t := ui.NewTester(func(c *ui.Context) {
		c.SetTheme(uiLight)
		ui.Row(c).Height(topBarH).Children(func() { a.tbTools(c, paletteLightCanvas, float32(room)) })
	}, 640, topBarH)
	t.SetRendering(false)
	var widths []int
	for room = 0; room <= 640; room++ {
		t.Frame()
		// The last button is always the overflow menu.
		n := len(tbStripRects) - 1
		if n == len(widths)+1 {
			widths = append(widths, room)
		}
		if n != len(widths) {
			panic("review Alma toolbar breakpoints")
		}
	}
	return widths
}

// A monochrome mask from the real MyGo button, including its icon scale
// and alignment. Text, accessibility, focus and commands stay with Tianshu.
func tsMask(size int, draw func(c *ui.Context)) string {
	raster := ui.Render(func(c *ui.Context) {
		c.SetTheme(uiLight)
		ui.Box(c).Fill().Background(ui.RGB(255, 255, 255)).Children(func() { draw(c) })
	}, size, size, 3)
	out := image.NewNRGBA(raster.Rect)
	var ink uint8
	for y := 0; y < raster.Rect.Dy(); y++ {
		for x := 0; x < raster.Rect.Dx(); x++ {
			v := 255 - raster.RGBAAt(x, y).R
			ink = max(ink, v)
			out.SetNRGBA(x, y, color.NRGBA{A: v})
		}
	}
	if ink == 0 {
		panic("empty Alma button")
	}
	// The resting opacity is part of the native sidebar button. Leave the
	// active, disabled and hover states to the web button using the mask.
	if ink < 255 {
		for i := 3; i < len(out.Pix); i += 4 {
			out.Pix[i] = uint8(int(out.Pix[i]) * 255 / int(ink))
		}
	}
	var data bytes.Buffer
	if err := png.Encode(&data, out); err != nil {
		panic(err)
	}
	return base64.StdEncoding.EncodeToString(data.Bytes())
}

// A single responsive padding rule can be expressed in CSS. Sample the
// native composer at every integer width and reject a different curve.
func tsComposer(a *App) map[string]any {
	var width int
	right := a.t2ListPadRTarget(nil, cgListPadR)
	t := ui.NewTester(func(c *ui.Context) {
		c.SetTheme(uiLight)
		col := ui.Column(c.Key("outer")).Width(float32(width)).Height(80)
		cmpInColumnW(col, right, 0, float32(width))
		col.Children(func() { ui.Box(c.Key("inside")).Fill().Label("inside") })
	}, 1600, 96)
	t.SetRendering(false)
	type insets struct {
		Left   float64 `json:"left"`
		Right  float64 `json:"right"`
		Bottom float64 `json:"bottom"`
	}
	round := func(n float32) float64 { return math.Round(float64(n)*1000) / 1000 }
	points := make(map[int]insets)
	for width = 320; width <= 1600; width++ {
		t.Frame()
		bounds, ok := t.Find("inside")
		if !ok || bounds.W <= 0 || bounds.H <= 0 {
			panic("review Alma composer layout")
		}
		points[width] = insets{round(bounds.X), round(float32(width) - bounds.X - bounds.W), round(80 - bounds.Y - bounds.H)}
	}
	start, end := 320, 1600
	for start < end && points[start+1] == points[320] {
		start++
	}
	for end > start && points[end-1] == points[1600] {
		end--
	}
	if start <= 320 || end >= 1600 || start >= end {
		panic("review Alma composer breakpoints")
	}
	minSizes, maxSizes := points[start], points[end]
	for i := start; i <= end; i++ {
		actual := points[i]
		check := func(value, from, to float64) {
			want := from + (to-from)*float64(i-start)/float64(end-start)
			if from <= 0 || to < from || math.Abs(value-want) > .002 {
				panic("review Alma composer interpolation")
			}
		}
		check(actual.Left, minSizes.Left, maxSizes.Left)
		check(actual.Right, minSizes.Right, maxSizes.Right)
		check(actual.Bottom, minSizes.Bottom, maxSizes.Bottom)
	}
	return map[string]any{"from": start, "to": end, "compact": minSizes, "wide": maxSizes, "listLeft": cgListPadL, "listRight": right}
}

func TianshuDesign(w io.Writer) {
	a := &App{current: "fixture", sidebarShown: true}
	var tab ui.Rect
	t := ui.NewTester(func(c *ui.Context) {
		c.SetTheme(uiLight)
		ui.Column(c).Fill().Children(func() {
			tab = a.hdsSegment(c, paletteLight, 0, 0, "tab", "Tianshu", nil, sbIServer, 0, 100, true).LayoutBounds()
			a.cmpSubmitButton(c, paletteLightCanvas, "", false, "send", func() {})
		})
	}, 320, 96)
	t.Frame()
	submit, ok := t.Find("send")
	if !ok || submit.W <= 0 || tab.H <= 0 || !sbNavInCluster() || hdsTrackDefault {
		panic("review Alma controls")
	}
	masks := map[string]string{}
	for k, glyph := range map[string]*ui.SVG{
		"files": artIFolderTree, "changes": artIFileDiff, "plan": sbIListTodo,
		"details": luSlidersHorizontal, "terminal": artITerminal, "browser": artIGlobe,
		"panel": srcIcPanelRight, "reader": sbIBookOpen, "more": artIEllipsis,
	} {
		masks[k] = tsMask(tbToolW, func(c *ui.Context) {
			a.artRailIconIn(c, paletteLightCanvas, glyph, tbToolIcon, ui.RGB(0, 0, 0), "control", true, nil)
		})
	}
	nav := map[string]string{}
	p := *paletteLight
	p.Foreground = ui.RGB(0, 0, 0)
	for name, glyph := range map[string]*ui.SVG{
		"toggle": luPanelLeftDashed, "back": luChevronLeft, "forward": luChevronRight, "search": luSearch, "new": luSquarePen,
	} {
		nav[name] = tsMask(iconBtn, func(c *ui.Context) {
			a.sbIconButton(c, &p, glyph, "nav", 0)
		})
	}
	widths := tsStrip(a)
	if len(widths) < len(masks)-1 {
		panic("review available Alma toolbar slots")
	}
	data := map[string]any{
		"widths": widths, "icons": masks, "navigation": nav, "composer": tsComposer(a),
		"light": tsColors(paletteLight), "dark": tsColors(paletteDark),
		"metrics": map[string]float32{
			"topbar": topBarH, "crumb": cvCrumbFs, "crumb-min": cvCrumbMinW, "project-max": cvCrumbProj,
			"tool": tbToolW, "tool-gap": tbToolGap, "nav": iconBtn, "nav-gap": sbClusterGap, "nav-end": sidebarMargin + sbClusterEndPad, "nav-width": sbClusterW, "icon": iconSize,
			"tab": tab.H, "tab-gap": hdsSegGap, "send": submit.W, "row-height": mgRowH, "row-radius": mgRowRadius,
			"body": textBody, "label": mgTextLabel, "menu": mgTextMenu, "sub": mgTextSub,
			"card": mgCardRadius, "pop": mgPopRadius, "standard": ccwWidths["standard"], "wide": ccwWidths["wide"],
		},
		"weight": sbRowWeight(true), "normal": sbRowWeight(false),
	}
	if err := json.NewEncoder(w).Encode(data); err != nil {
		panic(err)
	}
}
