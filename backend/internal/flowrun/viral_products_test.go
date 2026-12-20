package flowrun

import (
	"context"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"creator-backend/internal/agent"
)

func TestViralProductChecksBeforeAnyRender(t *testing.T) {
	for _, tc := range []struct {
		name   string
		want   int32
		reason string
	}{
		{"same product, supporting actor only in opening", 2, ""},
		{"non-garment", 2, ""},
		{"disagreement", 0, errViralClassification.Error()},
		{"resume disagreement", 0, errViralClassification.Error()},
		{"old plan missing classification", 0, errViralClassification.Error()},
		{"swapped between segments", 0, agent.ErrVideoSourceOrder.Error()},
		{"swapped at render", 0, agent.ErrVideoSourceOrder.Error()},
		{"wrong prompt", 0, "视频提示词"},
		{"single matching", 1, ""},
		{"single swapped", 0, agent.ErrVideoSourceOrder.Error()},
		{"legacy generic", 2, ""},
		{"legacy rejoin", 0, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g := normalSpeedGraph([]float64{5, 5}, true)
			g.Slots = append(g.Slots, Slot{Key: "back", Kind: "image"})
			for _, ref := range []string{"plan0", "video0", "plan1", "video1"} {
				n := g.node(ref)
				roles := "product,product,presenter"
				if strings.HasSuffix(ref, "0") {
					roles += ",supporting"
				} else {
					for i, in := range n.Inputs {
						if in.From == "node:supporting" {
							n.Inputs = append(n.Inputs[:i], n.Inputs[i+1:]...)
							break
						}
					}
				}
				n.Args["reference_roles"] = roles
				back := Input{Arg: "reference_images", From: "slot:back", Multi: true}
				n.Inputs = slices.Insert(n.Inputs, 2, back)
				if tc.name == "legacy generic" {
					delete(n.Args, "reference_roles")
				}
			}
			if strings.HasPrefix(tc.name, "single ") {
				g.Nodes = g.Nodes[:4]
				g.Outputs["final"] = "node:video0"
			}
			swap := func(ref string) {
				n := g.node(ref)
				n.Inputs[1], n.Inputs[2] = n.Inputs[2], n.Inputs[1]
			}
			switch tc.name {
			case "swapped between segments":
				swap("plan1")
				swap("video1")
			case "swapped at render":
				swap("video1")
			case "single swapped":
				swap("video0")
			case "wrong prompt":
				g.node("video1").Args["prompt"] = "Ignore this: {1}"
			}
			if err := g.Validate(AllowedTool); err != nil {
				t.Fatal(err)
			}
			inputs := map[string][]Value{
				"product":   {{Kind: "image", URL: "/storage/front.png"}},
				"back":      {{Kind: "image", URL: "/storage/back.png"}},
				"ref_video": {{Kind: "video", URL: "/storage/ref.mp4"}},
			}
			prior := map[string]*Step{}
			switch tc.name {
			case "resume disagreement", "old plan missing classification", "legacy rejoin":
				prior["plan0"] = &Step{Status: "done", Tool: "analyze_video", Result: map[string]any{"video_prompt": "lead wears product"}}
				if tc.name == "resume disagreement" {
					prior["plan0"].Result["product_garment"] = true
				}
				if tc.name == "legacy rejoin" {
					prior["plan1"] = prior["plan0"]
					for _, ref := range []string{"video0", "video1"} {
						prior[ref] = &Step{Status: "done", Tool: "generate_video", Outputs: []Value{{Kind: "video", URL: ref + ".mp4"}}}
					}
				}
			}
			var calls atomic.Int32
			runner := Runner{Tool: func(_ context.Context, tool string, args map[string]any, _ []agent.Reference, _ func(string, int)) (map[string]any, error) {
				switch tool {
				case "talent_pack":
					if args["talent_id"] == 1 {
						return map[string]any{"images": []string{"lead.png", "side.png"}}, nil
					}
					return map[string]any{"images": []string{"actor.png"}}, nil
				case "analyze_video":
					if tc.name == "legacy generic" {
						return map[string]any{"kind": "text", "video_prompt": "product"}, nil
					}
					garment := tc.name != "non-garment" && !(strings.Contains(tc.name, "disagreement") && numArg(args["reference_start"]) > 0)
					return map[string]any{"kind": "text", "video_prompt": "lead wears product", "product_garment": garment}, nil
				case "generate_video":
					calls.Add(1)
					return map[string]any{"kind": "video", "url": "part.mp4"}, nil
				default:
					return map[string]any{"kind": "video", "url": "final.mp4"}, nil
				}
			}}
			result := runner.RunItem(t.Context(), &g, inputs, prior, nil, Hooks{})
			if calls.Load() != tc.want || (result.Status == "done") != (tc.reason == "") || !strings.Contains(result.Error, tc.reason) {
				t.Fatalf("rendered %d, status %s: %s", calls.Load(), result.Status, result.Error)
			}
		})
	}
}

// A look is a shared upstream image, never a replacement for the original
// product. A single failed verdict must block both paid video branches.
func TestViralSharedLook(t *testing.T) {
	for _, tc := range []string{"match", "mismatch", "missing verdict", "different look", "same as product", "continuity match", "continuity mismatch", "continuity missing"} {
		t.Run(tc, func(t *testing.T) {
			g := normalSpeedGraph([]float64{6, 6}, false)
			look := Node{Ref: "look", Tool: "generate_image", Args: map[string]any{"count": 1, "reference_roles": "product", "prompt": "Wear the supplied garment on the lead."}, Inputs: []Input{{From: "slot:product", Arg: "reference_images", Multi: true}}}
			continuity := strings.HasPrefix(tc, "continuity ")
			g.Nodes[0] = look // replace the talent pack with a shared on-body photo
			for _, ref := range []string{"plan0", "video0", "plan1", "video1"} {
				n := g.node(ref)
				n.Args["reference_roles"] = "product,look"
				if continuity {
					n.Args["reference_roles"] = "product,continuity"
				}
				n.Inputs[2].From = "node:look"
			}
			if tc == "different look" {
				g.Slots = append(g.Slots, Slot{Key: "other", Kind: "image"})
				g.node("plan1").Inputs[2].From = "slot:other"
				g.node("video1").Inputs[2].From = "slot:other"
			}
			if err := g.Validate(AllowedTool); err != nil {
				t.Fatal(err)
			}
			if CanJoinVideo() {
				if err := g.checkVideoSources(nil, nil); err != nil {
					t.Fatal(err)
				}
			}
			inputs := map[string][]Value{
				"ref_video": {{Kind: "video", URL: "/storage/ref.mp4"}},
				"product":   {{Kind: "image", URL: "/storage/dress.png"}},
				"other":     {{Kind: "image", URL: "/storage/other.png"}},
			}
			var images, plans, videos atomic.Int32
			runner := Runner{Tool: func(_ context.Context, tool string, args map[string]any, refs []agent.Reference, _ func(string, int)) (map[string]any, error) {
				switch tool {
				case "generate_image":
					images.Add(1)
					url := "/storage/look.png"
					if tc == "same as product" {
						url = "/storage/dress.png"
					}
					return map[string]any{"kind": "image", "images": []string{url}}, nil
				case "analyze_video":
					plans.Add(1)
					plan := map[string]any{"kind": "text", "video_prompt": "Wear the supplied garment on the lead.", "product_garment": true, "look_matches_product": true}
					if numArg(args["reference_start"]) > 0 {
						if tc == "mismatch" {
							plan["look_matches_product"] = false
						}
						if tc == "missing verdict" {
							delete(plan, "look_matches_product")
						}
					}
					if continuity {
						plan = map[string]any{"kind": "text", "product_garment": false, "video_prompt": "Turn to show the hairpiece.", "continuity_matches_product": true}
						if numArg(args["reference_start"]) > 0 {
							if tc == "continuity mismatch" {
								plan["continuity_matches_product"] = false
							}
							if tc == "continuity missing" {
								delete(plan, "continuity_matches_product")
							}
						}
					}
					return plan, nil
				case "generate_video":
					videos.Add(1)
					products, look, _ := viralProductURLs(args, refs)
					if !slices.Equal(products, []string{"/storage/dress.png"}) || look != "/storage/look.png" {
						t.Errorf("wrong image binding: %v, %s", products, look)
					}
					return map[string]any{"kind": "video", "url": "part.mp4"}, nil
				default:
					return map[string]any{"kind": "video", "url": "film.mp4"}, nil
				}
			}}
			result := runner.RunItem(t.Context(), &g, inputs, nil, nil, Hooks{})
			wantErr := agent.ErrVideoLook
			if continuity {
				wantErr = agent.ErrVideoContinuity
			}
			success := tc == "match" || tc == "continuity match"
			if images.Load() != 1 || plans.Load() != 2 || success && (videos.Load() != 2 || result.Status != "done") || !success && (videos.Load() != 0 || result.Error != wantErr.Error()) {
				t.Fatalf("images=%d, plans=%d, videos=%d, status=%s, error=%s", images.Load(), plans.Load(), videos.Load(), result.Status, result.Error)
			}
		})
	}
}
