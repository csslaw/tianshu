//go:build !js

package main

import (
	"github.com/yetone/alma/desktop-native/internal/app"
	"os"
)

func main() {
	app.TianshuDesign(os.Stdout)
}
