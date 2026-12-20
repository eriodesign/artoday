package flowrun

import (
	"strings"
	"testing"
)

// A real person's front candidates must be drawn from their own photos, never from text alone.
func TestTalentPhotoFrontGraphUsesThePhotos(t *testing.T) {
	photos := []Value{{Kind: "image", URL: "/storage/private/talents/x/1.jpg"}, {Kind: "image", URL: "/storage/private/talents/x/2.jpg"}, {Kind: "image", URL: "/storage/private/talents/x/3.jpg"}}
	g, bind := TalentPhotoFrontGraph(photos, "", "")
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	items, err := g.Items(bind)
	if err != nil || len(items) != 1 {
		t.Fatalf("items: %v %v", items, err)
	}
	if len(items[0]["photo"]) != 1 || len(items[0]["more"]) != 2 {
		t.Fatalf("every photo is used once: %+v", items[0])
	}
	gen := g.node("gen")
	refs := 0
	for _, in := range gen.Inputs {
		if in.Arg == "reference_images" {
			refs++
			if in.Role != "character" {
				t.Fatalf("photos are identity references: %+v", in)
			}
		}
	}
	prompt, _ := gen.Args["prompt"].(string)
	if refs != 2 || !strings.Contains(prompt, "SAME real person") || !strings.Contains(prompt, "{1}") {
		t.Fatalf("gen must reference the photos: refs=%d prompt=%q", refs, prompt)
	}
	if spec := g.node("spec"); spec.Tool != "analyze_image" || !strings.Contains(spec.Args["question"].(string), "Do not guess") {
		t.Fatalf("identity text must come from the photos: %+v", spec)
	}
	// A single photo leaves the extra slot empty without failing.
	g, bind = TalentPhotoFrontGraph(photos[:1], "", "")
	if items, err := g.Items(bind); err != nil || len(items) != 1 || len(items[0]["more"]) != 0 {
		t.Fatalf("single photo: %v %v", items, err)
	}
}

func TestPhotoIdentityReachesImageAndViewPrompts(t *testing.T) {
	photos := []Value{{Kind: "image", URL: "/storage/primary.jpg"}, {Kind: "image", URL: "/storage/other.jpg"}}
	g, bindings := TalentPhotoFrontGraph(photos, "", "")
	args, refs, _, err := buildArgs(g.node("gen"), bindings, map[string]*Step{"spec": {Text: "distinctive freckles"}}, nil)
	if err != nil || len(refs) != 2 || refs[0].URL != photos[0].URL || refs[1].URL != photos[1].URL {
		t.Fatalf("wrong reference order: %+v %v", refs, err)
	}
	keys := args["reference_images"].([]string)
	if len(keys) != 2 || keys[0] != refs[0].ID || keys[1] != refs[1].ID {
		t.Fatalf("references did not reach the tool: %+v", args)
	}
	prompt := args["prompt"].(string)
	if !strings.Contains(prompt, "Image 1 is the primary") || !strings.Contains(prompt, "distinctive freckles") || !strings.Contains(prompt, "low bun") || !strings.Contains(prompt, "original hairline") {
		t.Fatalf("photo instructions: %s", prompt)
	}
	for _, real := range []bool{true, false} {
		graph, _, err := TalentViewsGraph(5, []string{"profile_left"}, "", "", 6.5, real)
		if err != nil || graph.Validate(AllowedTool) != nil {
			t.Fatalf("invalid view graph: %v", err)
		}
		prompt = graph.node("gen").Args["prompt"].(string)
		if !strings.Contains(prompt, "low bun") || strings.Contains(prompt, "original hairline") != real {
			t.Fatalf("wrong appearance for real=%v: %s", real, prompt)
		}
	}
}

func TestStudioHairForCandidates(t *testing.T) {
	for _, style := range []string{"", "  ", "short wavy hair"} {
		photo, _ := TalentPhotoFrontGraph([]Value{{Kind: "image", URL: "/source.jpg"}}, style, "")
		ai, _ := TalentCandidatesGraph("test", map[string]any{"age": "10 岁"}, style, "")
		if !strings.Contains(ai.node("spec").Args["instruction"].(string), "age: 10 岁") {
			t.Fatal("custom age did not reach the identity description")
		}
		for _, g := range []*Graph{photo, ai} {
			prompt := g.node("gen").Args["prompt"].(string)
			if strings.TrimSpace(style) == "" {
				for _, want := range []string{"low bun", "too short to tie", "forehead", "ears"} {
					if !strings.Contains(prompt, want) {
						t.Fatalf("missing %q in default style: %s", want, prompt)
					}
				}
			} else if !strings.Contains(prompt, style) || strings.Contains(prompt, "low bun") {
				t.Fatalf("conflicting hairstyle instructions: %s", prompt)
			}
		}
	}
}
