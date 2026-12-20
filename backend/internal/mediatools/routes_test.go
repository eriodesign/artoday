package mediatools

import (
	"creator-backend/internal/rustai"
	"testing"
)

func get(id string) Route {
	for _, r := range Defaults() {
		if r.ID == id {
			return r
		}
	}
	panic(id)
}
func TestAllDefaultsAndMetering(t *testing.T) {
	seen := map[string]bool{}
	for _, r := range Defaults() {
		if seen[r.ID] {
			t.Fatal(r.ID)
		}
		seen[r.ID] = true
		fake := rustai.ModelInfo{ID: r.Primary, Code: "primary", Modality: "image", EstimatedUSD: .009, MediaTool: r.Native}
		if r.ID == "translate" {
			fake.MediaTool = ""
		}
		if r.Video() {
			fake.Modality = "video"
			fake.Pricing.PerSecond = map[string]float64{"1080p": .01}
			fake.MaxSeconds = 60
		}
		list := []rustai.ModelInfo{fake}
		if r.Fallback != "" {
			list = append(list, rustai.ModelInfo{ID: r.Fallback, Modality: "image", Code: "backup", EstimatedUSD: .02})
		}
		if err := r.Check(list); err != nil {
			t.Fatal(r.ID, err)
		}
		p, err := r.Resolve(list, "", 4, 1)
		if err != nil || len(p.Candidates) == 0 || p.Candidates[0].Code != "primary" {
			t.Fatal(r.ID, err, p)
		}
		if r.Video() {
			if p.USD != .04 {
				t.Fatal(p.USD)
			}
			if _, err = r.Resolve(list, "", 61, 0); err == nil {
				t.Fatal("video exceeded duration")
			}
		}
	}
}
func TestPolicyAndPrice(t *testing.T) {
	r := get("try_on")
	primary := rustai.ModelInfo{MediaTool: "try_on", ID: r.Primary, Modality: "image", Code: "try", EstimatedUSD: .04, MaxRefs: 4}
	backup := rustai.ModelInfo{ID: r.Fallback, Code: "backup", Modality: "image", EstimatedUSD: .02, Pricing: rustai.Pricing{PerRef: .002}}
	list := []rustai.ModelInfo{primary, backup}
	p, err := r.Resolve(list, "2K", 0, 3)
	if err != nil || len(p.Candidates) != 2 || p.USD != .04 {
		t.Fatal(p, err)
	}
	r.Limit = .03
	p, err = r.Resolve(list, "2K", 0, 3)
	if err != nil || len(p.Candidates) != 1 || p.Candidates[0].Code != "backup" || p.USD != .026 {
		t.Fatal(p, err)
	}
	r.Limit = .001
	if _, err = r.Resolve(list, "", 0, 3); err == nil {
		t.Fatal("price cap")
	}
	r.Limit = 0
	primary.PriceSource = "public"
	backup.Deprecated = true
	if _, err = r.Resolve([]rustai.ModelInfo{primary, backup}, "", 0, 2); err == nil {
		t.Fatal("private account required")
	}
	r = get("cutout")
	r.Primary = "backup"
	if err = r.Check(list); err == nil {
		t.Fatal("general route cannot promise alpha")
	}
}
