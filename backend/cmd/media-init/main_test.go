package main

import "testing"

func TestInitialRoutes(t *testing.T) {
	routes := initialRoutes()
	seen := map[string]bool{}
	for _, r := range routes {
		if r.Limit != 0 || r.Primary == "" || r.Fallback == r.Primary || seen[r.ID] {
			t.Fatal(r.ID)
		}
		if r.Native == "cutout" && r.Fallback != "" {
			t.Fatal("cutout must preserve alpha")
		}
		if r.ID == "translate" && (r.Primary != "gpt-image-2.6-flare" || r.Fallback == "") {
			t.Fatal("translation route")
		}
		seen[r.ID] = true
	}
	if len(seen) != 16 || seen["product_main"] || !seen["scene"] || !seen["remove_text"] {
		t.Fatal(len(seen))
	}
}
