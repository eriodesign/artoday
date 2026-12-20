package flowrun

import (
	_ "embed"
	"encoding/json"
)

// This is a build-time allowlist. Submitted form data never defines permissions.
//
//go:generate node ../../../frontend/scripts/sync-market-catalog.mjs
//go:embed market_catalog.json
var catalogJSON []byte

type marketScreen struct {
	Max  int
	Kind string
}

type marketSpec struct {
	CopyModeField  string
	StageField     string
	Stages         []string
	Screens        []marketScreen
	Renderer       string
	LookStyles     []string
	LookViews      []string
	WigScenes      []string
	WigStudioGazes []string
	EditMode       string
	TextFields     []marketTextField
	VerifyModel    bool
	Limits         map[string]int
	Counts         []int
	Ratios         []string
	Enums          map[string][]string
	Platforms      []string
	Languages      []string
	Placements     map[string]string
	ShotEditor     bool
	ScreenPrefix   string
}

var marketSpecs = func() map[string]marketSpec {
	var specs map[string]marketSpec
	if err := json.Unmarshal(catalogJSON, &specs); err != nil {
		panic(err)
	}
	return specs
}()
