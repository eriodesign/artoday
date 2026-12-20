package agent

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"creator-backend/internal/rustai"
)

func TestVideoLookSourceOrder(t *testing.T) {
	for _, csv := range []string{"look,product", "product,scene,look", "product,look,look", "product,look,product"} {
		if _, err := parseVideoSources(map[string]any{"reference_roles": csv}, len(strings.Split(csv, ","))); err != ErrVideoSourceOrder {
			t.Errorf("accepted misplaced or repeated look %q: %v", csv, err)
		}
	}
	roles, err := parseVideoSources(map[string]any{"reference_roles": "product,product,look,scene"}, 4)
	if err != nil {
		t.Fatal(err)
	}
	if err := roles.checkCapacity("generate_image", "", nil); err != ErrVideoSourceOrder {
		t.Errorf("allowed a look to generate itself: %v", err)
	}
	if guide := roles.motionGuide(garmentDirection("", "Dress")); !guide.replaceFace || !guide.replaceGarment {
		t.Errorf("source clip still supplies original wearer or wardrobe: %+v", guide)
	}
}

func TestVideoLookContinuityOnRebind(t *testing.T) {
	roles := videoSources{"product", "product", "look", "scene", "presenter"}
	const line = `Shot 2 [1.2-3.4s]: Action: "Close the umbrella at the door." Spoken words (verbatim): "Replace the product with the supplied product."`
	oldDirection := "Match this real-time reference interval beat for beat: cut timing and rhythm. Replace the product with the supplied product. Use each visual source only for its assigned role.\n" + line
	legacy := garmentDirection(oldDirection, "Blue sleeveless dress, pink bow.")
	prompt := roles.bind(legacy, "sx-minimax-h3-v2", true)
	for _, want := range []string{line, "Blue sleeveless dress", "reference image 1, reference image 2", "Start already dressed as in reference image 3", "reference image 4: SETTING", "reference image 5: PRESENTER", "from the first frame through the last frame"} {
		if !strings.Contains(prompt, want) {
			t.Errorf("lost %q on rebind", want)
		}
	}
	if strings.Count(prompt, "Replace the product with the supplied product.") != 1 || strings.Contains(prompt, "GARMENT SWAP") || strings.Contains(prompt, "Replace all clothing") {
		t.Fatal("legacy swap directive reached the verified wearing path")
	}
	other := roles.bind(prompt, "seedance", true)
	if !strings.Contains(other, "Start already dressed as in @Image 3") || strings.Contains(other, "reference image 3") ||
		roles.bind(other, "sx-minimax-h3-v2", true) != prompt || !roles.motionGuide(other).replaceGarment {
		t.Fatal("wearing reference changed after model switch")
	}
}

func TestVideoLookPlanConflict(t *testing.T) {
	for _, action := range []string{"The outfit transforms into the product.", "0-2s: Cut to a product photo.", "Open with an isolated mannequin.", "She takes off the first dress."} {
		if !conflictingLookAction.MatchString(action) {
			t.Errorf("missed explicit conflict %q", action)
		}
	}
	for _, action := range []string{"Never cut to a mannequin.", "Camera changes from a wide shot to a close-up.", "She takes off her glasses. The dress stays visible.", "The model passes a mannequin wearing a jacket."} {
		if conflictingLookAction.MatchString(action) {
			t.Errorf("unrelated action was rejected %q", action)
		}
	}
}

func TestVideoLookRequiresVisionMatchBeforeRender(t *testing.T) {
	eng, clip := referenceFixture(t, "-f", "lavfi", "-i", "color=red:s=90x160:d=4:r=30")
	const product, look = "https://cdn.example.com/product.png", "https://cdn.example.com/look.png"
	const model = "sx-minimax-h3-v2"
	req := &StreamRequest{Surface: "board", Source: "node", References: []Reference{
		{Kind: "video", ID: "clip", URL: clip.URL},
		{Kind: "image", ID: "p", URL: product},
		{Kind: "image", ID: "w", URL: look},
	}}
	for _, args := range []map[string]any{
		{"mode": "first_frame"}, {"reference_intent": "style"},
		{"direction": "Presenter: Show hands only"}, {"direction": "Presenter: Show the product alone"},
	} {
		args["video"], args["reference_images"], args["reference_roles"] = "clip", []string{"p", "w"}, "product,look"
		stream := NewAGUIStream(httptest.NewRecorder())
		if _, err := eng.dispatchTool(t.Context(), stream, req, 1, "", "guard", "analyze_video", args); err != ErrVideoSourceOrder {
			t.Errorf("accepted wearing reference outside on-body R2V mode: %v, %v", args, err)
		}
	}
	for _, tc := range []struct {
		name    string
		garment any
		match   any
		motion  string
		accept  bool
	}{
		{"different garment", true, false, "", false},
		{"missing verdict", true, nil, "", false},
		{"text verdict", true, "true", "", false},
		{"text garment", "true", true, "", false},
		{"absent garment", nil, true, "", false},
		{"non garment", false, true, "", false},
		{"late dressing", true, true, "At the mirror she changes into the blue dress.", false},
		{"product insert", true, true, "Turn to the mirror. Then cut to a mannequin.", false},
		{"confirmed", true, true, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var renders atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/v1/chat/completions":
					var planner struct {
						Messages []struct {
							Content []struct {
								Text     string
								ImageURL struct{ URL string } `json:"image_url"`
							}
						}
					}
					if err := json.NewDecoder(r.Body).Decode(&planner); err != nil || len(planner.Messages) != 1 {
						t.Errorf("invalid planner request: %v", err)
						return
					}
					parts := planner.Messages[0].Content
					// Focused second-opinion audit sends only text + product + look (no contact sheet).
					if len(parts) == 3 {
						if parts[1].ImageURL.URL != product || parts[2].ImageURL.URL != look {
							t.Error("wrong focused audit image order")
						}
						body, _ := json.Marshal(map[string]any{"note": "different garment", "matches": false})
						fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, body)
						return
					}
					if len(parts) != 4 {
						t.Errorf("expected text, contact sheet, product, look: got %d parts", len(parts))
						return
					}
					if !strings.HasPrefix(parts[1].ImageURL.URL, "data:image/jpeg") || parts[2].ImageURL.URL != product || parts[3].ImageURL.URL != look {
						t.Error("wrong planner image order")
					}
					for _, want := range []string{"Image 2: PRODUCT", "Image 3: WEARING REFERENCE", "look_matches_product", "from the first frame through the last frame", "Preserve the source actions, props, occlusions and camera motion", "Never insert a still", "Preserve the visible setting"} {
						if !strings.Contains(parts[0].Text, want) {
							t.Errorf("missing planner instruction %q", want)
						}
					}
					for _, old := range []string{"explicitly instruct removing", "Keep the clip's clothing", "Replace the product with the supplied product."} {
						if strings.Contains(parts[0].Text, old) {
							t.Errorf("conflicting planner cue %q", old)
						}
					}
					plan := map[string]any{"video_prompt": firstNonEmpty(tc.motion, "Turn toward the mirror."), "product_garment": tc.garment, "garment_details": ""}
					if tc.garment == nil {
						delete(plan, "product_garment")
					} else if tc.garment != false {
						plan["garment_details"] = "Blue sleeveless dress with a pink bow."
					}
					if tc.match != nil {
						plan["look_matches_product"] = tc.match
					}
					body, _ := json.Marshal(plan)
					fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, body)
				case "/v1/videos/generations":
					renders.Add(1)
					var video rustai.VideoRequest
					if err := json.NewDecoder(r.Body).Decode(&video); err != nil {
						t.Error(err)
						return
					}
					if !slices.Equal(video.ReferenceImages, []string{product, look}) || len(video.ReferenceVideos) != 1 || video.SourceImageURL != "" {
						t.Error("expected original product and look as separate R2V slots, without a first frame")
					}
					for _, want := range []string{"reference image 1: PRODUCT garment", "reference image 2: WEARING REFERENCE", "Start already dressed as in reference image 2", "reference video 1 sets shot timing", "from the first frame through the last frame", "Never insert a still", "Blue sleeveless dress with a pink bow.", "Turn toward the mirror.", "setting and light of each shot"} {
						if !strings.Contains(video.Prompt, want) {
							t.Errorf("missing render binding %q", want)
						}
					}
					for _, old := range []string{"GARMENT SWAP", "Replace all clothing", "Replace the product with the supplied product."} {
						if strings.Contains(video.Prompt, old) {
							t.Errorf("conflicting render cue %q", old)
						}
					}
					_, _ = w.Write([]byte(`{"video_url":"http://127.0.0.1:0/fixture.mp4"}`))
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			eng.RustAI = rustai.NewClient(srv.URL, "sk-test")
			stream := NewAGUIStream(httptest.NewRecorder())
			args := map[string]any{
				"video": "clip", "reference_images": []string{"p", "w"}, "reference_roles": "product,look",
				"target_model": model, "mode": "r2v", "reference_intent": "shots",
				"direction": "Match this real-time reference interval beat for beat: camera. Replace the product with the supplied product. Use each visual source only for its assigned role.",
				"duration":  4, "reference_start": 0, "reference_end": 4,
			}
			result, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "plan", "analyze_video", args)
			if !tc.accept {
				if err != ErrVideoLook || result != nil || renders.Load() != 0 {
					t.Fatalf("expected rejection before rendering, got %v, renders=%d", err, renders.Load())
				}
				return
			}
			if err != nil || result["product_garment"] != true || result["look_matches_product"] != true {
				t.Fatalf("missing garment or verified look: %v", err)
			}
			render := map[string]any{
				"reference_videos": []string{"clip"}, "reference_images": args["reference_images"], "reference_roles": args["reference_roles"],
				"model": model, "duration": 4, "reference_start": 0, "reference_end": 4, "prompt": "Turn toward the mirror.",
			}
			if _, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "edited", "generate_video", render); err != ErrVideoLook || renders.Load() != 0 {
				t.Fatalf("accepted an edited prompt missing the garment decision: %v", err)
			}
			render["prompt"] = result["video_prompt"]
			if _, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "render", "generate_video", render); err != nil || renders.Load() != 1 {
				t.Fatalf("expected one verified render: %v, renders=%d", err, renders.Load())
			}
		})
	}
}

func TestContinuitySources(t *testing.T) {
	roles := videoSources{"product", "continuity", "scene", "presenter"}
	args := map[string]any{"reference_roles": strings.Join(roles, ",")}
	if err := CheckVideoSources("analyze_video", args, len(roles), nil); err != nil {
		t.Fatal(err)
	}
	if err := CheckVideoSources("generate_image", args, len(roles), nil); err != ErrVideoSourceOrder {
		t.Fatal("guide cannot reference itself")
	}
	prompt := roles.bind("Turn and show the back of the wig.", "wan", true)
	if !strings.Contains(prompt, "@Image 2: CONTINUITY STILL") || strings.Contains(prompt, "WEARING REFERENCE") || !roles.motionGuide(prompt).replaceFace {
		t.Fatal(prompt)
	}
	for _, bad := range []string{"product,look,continuity", "product,scene,continuity", "product,continuity,continuity"} {
		if err := CheckVideoSources("analyze_video", map[string]any{"reference_roles": bad}, 3, nil); err != ErrVideoSourceOrder {
			t.Fatal(bad)
		}
	}
}

func TestContinuityPlannerAndRenderer(t *testing.T) {
	eng, clip := referenceFixture(t, "-f", "lavfi", "-i", "color=red:s=90x160:d=4:r=30")
	const product, guide = "https://cdn.example.com/wig.jpg", "https://cdn.example.com/set.jpg"
	req := &StreamRequest{Surface: "board", Source: "node", References: []Reference{
		{Kind: "video", ID: "v", URL: clip.URL}, {Kind: "image", ID: "p", URL: product}, {Kind: "image", ID: "g", URL: guide},
	}}
	var planned, renders atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/chat/completions":
			var planner struct {
				Messages []struct {
					Content []struct {
						Text     string
						ImageURL struct{ URL string } `json:"image_url"`
					}
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&planner); err != nil || len(planner.Messages) == 0 {
				t.Error("missing planner messages")
				return
			}
			parts := planner.Messages[0].Content
			// Focused second-opinion check sends only text + product + continuity still (no contact sheet).
			if len(parts) == 3 {
				if parts[1].ImageURL.URL != product || parts[2].ImageURL.URL != guide {
					t.Error("wrong focused check images")
				}
				body, _ := json.Marshal(map[string]any{"note": "core product missing", "matches": false})
				fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, body)
				return
			}
			if len(parts) != 4 {
				t.Errorf("missing planner images: got %d", len(parts))
				return
			}
			text := parts[0].Text
			if !strings.Contains(text, "Image 3: CONTINUITY STILL") || !strings.Contains(text, "continuity_matches_product") {
				t.Error("missing comparison instructions")
			}
			verdict := []any{false, "true", true}[planned.Add(1)-1]
			body, _ := json.Marshal(map[string]any{"video_prompt": "Turn to show the back.", "product_garment": false, "continuity_matches_product": verdict})
			fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, body)
		case "/v1/videos/generations":
			renders.Add(1)
			var v rustai.VideoRequest
			if err := json.NewDecoder(r.Body).Decode(&v); err != nil || !slices.Equal(v.ReferenceImages, []string{product, guide}) || len(v.ReferenceVideos) != 1 || !strings.Contains(v.Prompt, "reference image 2: CONTINUITY STILL") {
				t.Error("missing shared guide in renderer")
			}
			_, _ = w.Write([]byte(`{"video_url":"http://127.0.0.1:0/fixture.mp4"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	eng.RustAI = rustai.NewClient(srv.URL, "sk-test")
	stream := NewAGUIStream(httptest.NewRecorder())
	const model = "sx-minimax-h3-v2"
	for i := 0; i < 3; i++ {
		args := map[string]any{"video": "v", "reference_images": []string{"p", "g"}, "reference_roles": "product,continuity", "target_model": model, "mode": "r2v", "reference_intent": "shots", "brief": "wig", "duration": 4, "reference_start": 0, "reference_end": 4}
		result, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "plan", "analyze_video", args)
		if i < 2 {
			if err != ErrVideoContinuity || renders.Load() != 0 {
				t.Fatalf("invalid verdict reached renderer: %v", err)
			}
			continue
		}
		if err != nil || result["continuity_matches_product"] != true {
			t.Fatalf("verified guide rejected: %v", err)
		}
		render := map[string]any{"reference_videos": []string{"v"}, "reference_images": args["reference_images"], "reference_roles": args["reference_roles"], "model": model, "duration": 4, "reference_start": 0, "reference_end": 4, "prompt": result["video_prompt"]}
		if _, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "render", "generate_video", render); err != nil || renders.Load() != 1 {
			t.Fatalf("verified guide not rendered: %v", err)
		}
	}
}

func TestFocusedProductReverifyRescuesFalseNegative(t *testing.T) {
	eng, clip := referenceFixture(t, "-f", "lavfi", "-i", "color=red:s=90x160:d=4:r=30")
	const product, still, presenter = "https://cdn.example.com/outfit-set.webp", "https://cdn.example.com/still.png", "https://cdn.example.com/presenter.webp"
	req := &StreamRequest{Surface: "board", Source: "node", References: []Reference{
		{Kind: "video", ID: "v", URL: clip.URL},
		{Kind: "image", ID: "p", URL: product},
		{Kind: "image", ID: "s", URL: still},
		{Kind: "image", ID: "m", URL: presenter},
	}}

	for _, tc := range []struct {
		name        string
		role        string
		matchField  string
		focusedPass bool
		wantErr     error
	}{
		{"continuity rescued on omitted accessories", "continuity", "continuity_matches_product", true, nil},
		{"continuity rejected on true mismatch", "continuity", "continuity_matches_product", false, ErrVideoContinuity},
		{"look rescued on cropped hem", "look", "look_matches_product", true, nil},
		{"look rejected on true mismatch", "look", "look_matches_product", false, ErrVideoLook},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var focusedCalls atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var reqBody struct {
					Messages []struct {
						Content []struct {
							Text     string
							ImageURL struct{ URL string } `json:"image_url"`
						}
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&reqBody); err != nil || len(reqBody.Messages) != 1 {
					t.Errorf("bad request: %v", err)
					return
				}
				parts := reqBody.Messages[0].Content
				if len(parts) == 5 {
					// Planner call: text + contactSheet + product + still + presenter.
					if !strings.Contains(parts[0].Text, "omitted secondary styling") {
						t.Errorf("planner prompt missing anti-false-negative guidance")
					}
					plan := map[string]any{
						"video_prompt":    "Pose naturally showing the cream blouse and lavender tiered skirt.",
						"product_garment": true,
						"garment_details": "Cream bow blouse with sheer sleeves and lavender tiered ruffle skirt.",
						tc.matchField:     false,
					}
					body, _ := json.Marshal(plan)
					fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, body)
					return
				}
				// Focused re-check: ONLY text + product + still (no contact sheet, no presenter).
				focusedCalls.Add(1)
				if len(parts) != 3 || parts[1].ImageURL.URL != product || parts[2].ImageURL.URL != still {
					t.Errorf("focused check should send only product and still, got %d parts", len(parts))
					return
				}
				if !strings.Contains(parts[0].Text, "framing crops") || !strings.Contains(parts[0].Text, "secondary styling props") {
					t.Errorf("focused check missing crop/accessory tolerance guidance")
				}
				body, _ := json.Marshal(map[string]any{"note": "main blouse and skirt match", "matches": tc.focusedPass})
				fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, body)
			}))
			defer srv.Close()

			eng.RustAI = rustai.NewClient(srv.URL, "sk-test")
			stream := NewAGUIStream(httptest.NewRecorder())
			args := map[string]any{
				"video":            "v",
				"reference_images": []string{"p", "s", "m"},
				"reference_roles":  "product," + tc.role + ",presenter",
				"target_model":     "sx-minimax-h3-v2",
				"mode":             "r2v",
				"reference_intent": "shots",
				"duration":         4,
				"reference_start":  0,
				"reference_end":    4,
			}
			result, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "plan", "analyze_video", args)
			if focusedCalls.Load() != 1 {
				t.Fatalf("expected 1 focused re-check call, got %d", focusedCalls.Load())
			}
			if tc.wantErr != nil {
				if err != tc.wantErr || result != nil {
					t.Fatalf("expected %v, got result=%v err=%v", tc.wantErr, result, err)
				}
				return
			}
			if err != nil || result[tc.matchField] != true {
				t.Fatalf("expected rescue to succeed, got result=%v err=%v", result, err)
			}
		})
	}
}

func TestBeforeRevealStateOmitsProductAndSkipsWigBoilerplate(t *testing.T) {
	// System boilerplate mentioning "including hairpieces" must NOT trigger wig rules on a dress.
	dressPrompt := "PRODUCT governs the item even if worn, including hairpieces.\nWear the supplied garment from the first frame."
	if isWigPrompt(dressPrompt) {
		t.Fatal("boilerplate 'including hairpieces' falsely triggered wig prompt")
	}
	if !isWigPrompt("Black curly lace-front wig try-on.") {
		t.Fatal("real wig prompt was missed")
	}
	boundDress := (videoSources{"product", "continuity", "presenter"}).bindCastMode(dressPrompt, "sx-minimax-h3-v2", true, nil, true)
	if strings.Contains(boundDress, "For a wig") {
		t.Fatalf("dress director prompt received wig directive:\n%s", boundDress)
	}

	// product_state=before permits continuity,presenter without product, and forbids product/look.
	if _, err := parseVideoSources(map[string]any{"product_state": "before", "reference_roles": "continuity,presenter"}, 2); err != nil {
		t.Fatalf("before state continuity,presenter rejected: %v", err)
	}
	if _, err := parseVideoSources(map[string]any{"product_state": "before", "reference_roles": "presenter,scene,composition"}, 3); err != nil {
		t.Fatalf("before look presenter,scene,composition rejected: %v", err)
	}
	if _, err := parseVideoSources(map[string]any{"product_state": "before", "reference_roles": "product,presenter"}, 2); err != ErrVideoSourceOrder {
		t.Fatalf("expected product to be forbidden in before state, got %v", err)
	}
	beforeBound := (videoSources{"continuity", "presenter"}).bindCastMode("Casual opening pose before flash transition.", "sx-minimax-h3-v2", true, nil, true)
	if strings.Contains(beforeBound, wearingContinuity) || strings.Contains(beforeBound, "exact garment") {
		t.Fatalf("before-state video prompt leaked garment lock:\n%s", beforeBound)
	}
	if !strings.Contains(beforeBound, "bare-faced") {
		t.Fatalf("before-state video prompt missing pre-reveal guidance:\n%s", beforeBound)
	}
}
