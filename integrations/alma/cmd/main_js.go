//go:build js && wasm

package main

import (
	"syscall/js"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"github.com/yetone/alma/desktop-native/internal/app"
)

func main() {
	g := js.Global()
	a := app.New()
	view, err := a.TianshuReader([]byte(g.Get("tianshuInitial").String()), func(count int, dark bool) {
		g.Call("tianshuPainted", count, dark)
	})
	g.Delete("tianshuInitial")
	if err != nil {
		return
	}
	mygo.App.WhenReady(func() {
		win := mygo.NewWindow(mygo.WindowOptions{Content: ui.View(view)})
		a.Attach(win)
	})
	mygo.App.OnQuit(a.Close)
	_ = mygo.App.Run()
}
