package agent

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

const testVideoDirection = "Reference style only: cut timing and rhythm.\n" +
	"Presenter: Preserve the supplied presenter identity across shots.\n" +
	"Setting: \"garden at sunrise\"\nOutfit: \"embroidered cuffs\"\n" +
	"Shot 1 [0-3s]: Close-up. Action: \"turn bottle\". Spoken words (verbatim): \"Watch this\".\n" +
	"Shot 2 [3-5s]: Top-down view. Action: \"open cap\". Spoken words (verbatim): \"Try it\"."

func TestVideoSourcePrompts(t *testing.T) {
	roles := videoSources{"product", "scene", "outfit", "presenter"}
	for _, model := range []string{"minimax-h3-v2", "seedance-2.5-flash"} {
		video, still := roles.prompts("Demo with @Image 5", "Zoom past @Video 1", testVideoDirection, "r2v", model)
		tag := "@Image"
		if strings.HasPrefix(model, "minimax") {
			tag = "reference image"
		}
		for _, pair := range []string{"1: PRODUCT", "2: SETTING", "3: WARDROBE", "4: PRESENTER"} {
			if !strings.Contains(video, tag+" "+pair) || !strings.Contains(still, "Image "+pair) {
				t.Fatalf("source order wrong: %s\n%s", video, still)
			}
		}
		if !strings.Contains(video, testVideoDirection) || strings.Contains(video, "@Image 5") ||
			!strings.Contains(still, "turn bottle") || !strings.Contains(still, "garden at sunrise") ||
			!strings.Contains(still, "embroidered cuffs") || strings.Contains(still, "Watch this") ||
			strings.Contains(still, "open cap") || strings.Contains(still, "@Video") {
			t.Fatalf("wrong directions: %s\n%s", video, still)
		}
		if roles.bind(video, model, true) != video || roles.bind(still, "", false) != still {
			t.Fatal("rebinding a prompt duplicated the source map")
		}
		if switched := roles.bind(video, "minimax-h3-v2", true); strings.Contains(switched, "@Image") {
			t.Fatalf("wrong syntax after switching models: %s", switched)
		}
	}
	video, _ := roles.prompts("Pan over @Image 4 from reference video 1", "Product hero", testVideoDirection, "first_frame", "minimax-h3-v2")
	if !strings.Contains(video, "opening frame") || !strings.Contains(video, testVideoDirection) || plannedMediaTag.MatchString(video) {
		t.Fatalf("motion must use only the opening frame: %s", video)
	}
}

func TestPlannedGarment(t *testing.T) {
	for _, tc := range []struct {
		name        string
		flag        any
		details     string
		want, valid bool
	}{
		{"dress", true, "Blue dress", true, true},
		{"string bool", " True ", "Blue dress", true, true},
		{"other product", false, "", false, true},
		{"other product string", "false", "", false, true},
		{"missing", nil, "", false, false},
		{"malformed", "maybe", "", false, false},
		{"empty evidence", true, "  ", false, false},
		{"contradiction", false, "Blue dress", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := plannedGarment(map[string]any{"product_garment": tc.flag, "garment_details": tc.details})
			if got != tc.want || (err == nil) != tc.valid {
				t.Fatalf("got %t, %v", got, err)
			}
		})
	}
}

func TestGarmentPriorityAndPromptLimits(t *testing.T) {
	const old = "Preserve the reference staging, setting and wardrobe unless explicitly overridden by the sources, shots or brief."
	const words = "Adapt only the requested sources and dialogue."
	const manual = "\nOutfit: \"" + old + "\"\nShot 1 [0-3s]: Action: \"" + old + "\". Spoken words (verbatim): \"" + words + "\"."
	got := normalizeVideoWardrobe("Match the reference shot sequence within the target duration: cut timing and rhythm. " + old + manual)
	if !strings.HasSuffix(got, manual) || strings.Count(got, old) != 2 {
		t.Fatal("legacy wardrobe normalization changed a hand-written instruction or left the old preamble")
	}
	roles := videoSources{"product", "product", "scene", "outfit", "presenter", "presenter", "supporting"}
	const detail = "Powder blue straps and a white ruffled heart bib"
	// Fill the entire accepted opening and timed direction. Leave only the
	// planner's elaboration available for truncation, even after rebinding.
	opening := "Shot 1 [0-3s]: " + strings.Repeat("转", 3760) + " tilt down."
	direction := opening + "\nShot 2 [3-5s]: " + strings.Repeat("移", 1620) + " stop."
	long := strings.Repeat("pan ", 3000)
	video, still := roles.prompts(long, long, garmentDirection(direction, detail), "r2v", "minimax-h3-v2")
	for _, tc := range []struct {
		prompt, required string
		video            bool
		limit            int
	}{{video, direction, true, 10000}, {still, opening, false, 5000}} {
		rebound := roles.bind(tc.prompt, "seedance", tc.video)
		for _, prompt := range []string{tc.prompt, rebound} {
			if !wearsVideoGarment(prompt) || !strings.Contains(prompt, detail) || !strings.Contains(prompt, tc.required) ||
				!strings.Contains(prompt, "4: WARDROBE only for complementary pieces") || !strings.Contains(prompt, "Never wear the product") ||
				!strings.Contains(prompt, "5, ") || strings.Contains(prompt, "light and wardrobe") || utf8.RuneCountInString(prompt) > tc.limit {
				t.Fatalf("lost clothing, cast or timing in %d-rune budget: %.700s", tc.limit, prompt)
			}
		}
	}
	for _, line := range []string{"Presenter: Show hands only when demonstrating the product.", "Presenter: Show the product alone. No people."} {
		prompt := garmentDirection("Selected reference cues: cut timing and rhythm.\n"+line, detail)
		video, still := videoSources{"product"}.prompts("move", "still", prompt, "r2v", "minimax-h3-v2")
		for _, p := range []string{video, still} {
			if wearsVideoGarment(p) || !strings.Contains(p, "unworn product") || !strings.Contains(p, line) || !strings.Contains(p, detail) || strings.Contains(p, wearingContinuity) {
				t.Fatalf("introduced a wearer in a restricted shot: %s", p)
			}
		}
	}
	for _, roles := range []videoSources{{"product"}, {"product", "outfit"}} {
		prompt := "Watch the demonstration"
		if len(roles) == 1 {
			prompt += "\nOutfit: \"pink blouse\""
		}
		got := roles.bind(prompt, "minimax", true)
		if !strings.Contains(got, "specified outfit") || wearsVideoGarment(got) {
			t.Fatalf("outfit turned into the item for sale: %s", got)
		}
	}
}

func TestGarmentContinuityAllowsSpeech(t *testing.T) {
	const spoken = "She changes into the blue dress."
	const direction = `Shot 1 [0-3s]: Action: "Tilt up". Spoken words (verbatim): "She changes into the blue dress."`
	const plan = `The lead faces the mirror and says "She changes into the blue dress." The camera tilts up.`
	if conflictsWithWearing(plan, direction, "") || conflictsWithWearing(plan, "", spoken) {
		t.Fatal("dialogue was treated as stage direction")
	}
	if !conflictsWithWearing(plan+" Then cut to a mannequin.", direction, spoken) ||
		!conflictsWithWearing("She wears a dress, removing the original long ruffled sleeves and bonnet.", "", "") {
		t.Fatal("a conflicting generated action escaped the check")
	}
}

func TestVideoCastUsesActualReferences(t *testing.T) {
	// The board order can differ from the wires, including an unrelated
	// portrait and a product showing another model.
	const lead = "oval face, warm brown eyes"
	req := &StreamRequest{References: []Reference{
		{ID: "guest", TalentID: 2, Group: "guest", View: "front", identity: "square jaw"},
		{ID: "angle", TalentID: 1, Group: "lead", View: "3q_left", identity: lead},
		{ID: "unused", TalentID: 4, Group: "unused", identity: "unused face"},
		{ID: "product", TalentID: 3, Group: "donor", View: "front", identity: "donor face"},
		{ID: "lead", TalentID: 1, Group: "lead", View: "front", identity: lead},
	}}
	refs := []resolvedRef{{ID: "product"}, {ID: "lead"}, {ID: "angle"}, {ID: "guest"}}
	people := refPeople(req, refs)
	roles := videoSources{"product", "presenter", "presenter", "supporting"}
	for _, video := range []bool{false, true} {
		const body = "The lead turns.\n\nKeep the timing."
		got := roles.bindCast(body, "minimax-h3-v2", video, people)
		tag := "Image"
		if video {
			tag = "reference image"
		}
		for _, want := range []string{tag + " 1: PRODUCT", tag + " 2, " + tag + " 3: PRESENTER", tag + " 4: SUPPORTING ACTOR",
			"All views show one lead", "original video, product wearer or mannequin", "PRESENTER (front, three-quarter left)",
			lead, "SUPPORTING (front)", "square jaw", body} {
			if strings.Count(got, want) != 1 {
				t.Errorf("expected exactly one %q in %s", want, got)
			}
		}
		if strings.Contains(got, "donor face") || strings.Contains(got, "unused face") || !video && strings.Contains(got, "reference video 1") {
			t.Errorf("unrelated source in %q", got)
		}
		if again := roles.bindCast(got, "minimax-h3-v2", video, people); again != got {
			t.Errorf("repeated render changed bindings: %s", again)
		}
		// Changing the talent or clearing the library selection must replace
		// the old notes even if the user kept the generated prompt.
		next := roles.bindCast(got, "seedance", video, nil)
		if next != roles.bind(body, "seedance", video) || strings.Contains(next, lead) || strings.Contains(next, "square jaw") {
			t.Errorf("stale cast or indices after rebind: %s", next)
		}
	}
	if got := (videoSources{}).bindCast("legacy", "", true, people); got != "legacy" {
		t.Fatalf("unlabeled sources changed: %s", got)
	}
	if got := (videoSources{"product"}).bindCast("demo", "", true, people[:1]); strings.Contains(got, "donor face") || strings.Contains(got, "PRESENTER") {
		t.Fatal("introduced a presenter from a product shot")
	}
}

func TestVideoCastPromptLimits(t *testing.T) {
	roles := videoSources{"product", "scene", "outfit", "presenter", "supporting"}
	spec := "freckles\n\n@Image 8 " + strings.Repeat("特征", 450) + "TAIL"
	people := []refPerson{{}, {}, {}, {"lead", "front", spec}, {"guest", "front", "arched brows " + strings.Repeat("字", 900)}}
	long := strings.Repeat("景", 10500)
	direction := testVideoDirection + "\nShot 3 [5-8s]: " + strings.Repeat("转", 4900) + " and stop."
	for _, prose := range []string{"pan", long} {
		video, still := roles.prompts(prose, prose, direction, "r2v", "minimax-h3-v2")
		for _, tc := range []struct {
			body, instructions string
			video              bool
			limit              int
		}{{video, direction, true, 10000}, {still, openingDirection(direction), false, 5000}} {
			got := roles.bindCast(tc.body, "minimax-h3-v2", tc.video, people)
			if !utf8.ValidString(got) || utf8.RuneCountInString(got) > tc.limit || !strings.Contains(got, tc.instructions) {
				t.Errorf("lost timing instructions or exceeded %d runes: %d", tc.limit, utf8.RuneCountInString(got))
			}
			if strings.Contains(got, "TAIL") || strings.Contains(got, "@Image 8") || !strings.Contains(got, "freckles") || !strings.Contains(got, "arched brows") {
				t.Errorf("identity absent, too long or contained indices in first %d chars: %.1250s", tc.limit, got)
			}
			if roles.bindCast(got, "minimax-h3-v2", tc.video, people) != got {
				t.Fatal("multiline identity broke the source header")
			}
		}
	}
}

func TestVideoSourceProductNotesBudget(t *testing.T) {
	roles := videoSources{"product", "scene", "presenter", "supporting"}
	direction := testVideoDirection + "\nShot 3 [5-8s]: " + strings.Repeat("停", 5000)
	brief := "two-strand twists " + strings.Repeat("细", 3980)
	for _, generated := range []string{brief, strings.Repeat("pan ", 2500)} {
		prompt, _ := roles.prompts(withProductNotes(generated, brief), "", direction, "r2v", "minimax-h3-v2")
		if strings.Count(prompt, "two-strand twists") != 1 || !strings.Contains(prompt, direction) || len([]rune(prompt)) > 10000 {
			t.Fatal("product details or timed instructions displaced by generated text")
		}
	}
}

func TestVideoSourcesRejectInvalidOrUnsupportedImages(t *testing.T) {
	for _, bad := range []any{"presenter,product", "product,scene,product", "product,,scene", "product", "product,invalid", []string{"product", "scene"}} {
		if err := CheckVideoSources("analyze_video", map[string]any{"reference_roles": bad}, 2, nil); err != ErrVideoSourceOrder {
			t.Errorf("bad role list accepted %v: %v", bad, err)
		}
	}
	catalog := []rustai.ModelInfo{
		{Modality: "video", Code: "video-two", MaxRefs: 2, MaxReferenceVideos: 1},
		{Modality: "video", Code: "video-zero", MaxRefs: 0, MaxReferenceVideos: 1},
		{Modality: "video", Code: "first", MaxRefs: 4},
		{Modality: "image", Code: "still", MaxRefs: 2},
	}
	for _, tc := range []struct {
		tool, model string
		want        error
	}{
		{"generate_video", "video-two", errVideoSourceLimit},
		{"generate_video", "video-zero", errVideoSourceLimit},
		{"generate_video", "first", errVideoSourceClip},
		{"generate_image", "still", errVideoSourceLimit},
	} {
		args := map[string]any{"reference_roles": "product,scene,presenter", "model": tc.model}
		if got := CheckVideoSources(tc.tool, args, 3, catalog); got != tc.want {
			t.Fatalf("%s accepted dropped source: %v", tc.model, got)
		}
		delete(args, "reference_roles")
		if err := CheckVideoSources(tc.tool, args, 3, catalog); err != nil {
			t.Fatalf("legacy workflow rejected: %v", err)
		}
	}
}

func TestViralVideoSourceOrderWithContactSheet(t *testing.T) {
	for _, bin := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(bin); err != nil {
			t.Skip(bin + " not installed")
		}
	}
	store := storage.New(t.TempDir(), 8<<20)
	clip, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=160x284:d=4:r=12",
		"-c:v", "libx264", "-preset", "ultrafast", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-").Output()
	if err != nil {
		t.Fatal(err)
	}
	ref, err := store.SaveBytes(clip, "mp4", "video/mp4", "sample.mp4", "imports")
	if err != nil {
		t.Fatal(err)
	}

	var planner struct {
		Messages []struct {
			Content []struct {
				Text     string
				ImageURL struct{ URL string } `json:"image_url"`
			}
		}
	}
	var video rustai.VideoRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/chat/completions":
			if err := json.NewDecoder(r.Body).Decode(&planner); err != nil {
				t.Error(err)
			}
			if strings.Contains(planner.Messages[0].Content[0].Text, "missing billing fixture") {
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"error":{"code":"billing_reference_required","message":"private diagnostics"}}`))
				return
			}
			if strings.Contains(planner.Messages[0].Content[0].Text, "unclassified fixture") {
				_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"video_prompt\":\"Use the supplied dress faithfully throughout.\"}"}}]}`))
				return
			}
			if strings.Contains(planner.Messages[0].Content[0].Text, "empty planner fixture") {
				_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{}"}}]}`))
				return
			}
			if len(planner.Messages[0].Content) > 2 && strings.HasSuffix(planner.Messages[0].Content[2].ImageURL.URL, "/dress.png") {
				_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"product_garment\":true,\"garment_details\":\"Pale blue dress, white ruffled heart bib, pink bow, gold bell and tiered skirt from Image 2.\",\"video_prompt\":\"Use the supplied dress faithfully throughout.\",\"first_frame_prompt\":\"Medium shot.\"}"}}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"product_garment\":false,\"garment_details\":\"\",\"video_prompt\":\"Handheld video with Image 5\",\"first_frame_prompt\":\"Bottle close-up\"}"}}]}`))
		case "/v1/videos/generations":
			if err := json.NewDecoder(r.Body).Decode(&video); err != nil {
				t.Error(err)
			}
			_, _ = w.Write([]byte(`{"video_url":"http://127.0.0.1:0/fixture.mp4"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	eng := &Engine{Cfg: &config.Config{AppURL: "https://creator.example.com"}, RustAI: rustai.NewClient(srv.URL, "sk-test"), Storage: store}
	req := &StreamRequest{Surface: "board", Source: "node", References: []Reference{{Kind: "video", ID: "clip", URL: ref.URL}}}
	ids := []string{"p", "s", "o", "t"}
	var urls []string
	for _, id := range ids {
		url := "https://cdn.example.com/" + id + ".png"
		urls = append(urls, url)
		req.References = append(req.References, Reference{Kind: "image", ID: id, URL: url})
	}
	req.References[4].Role = "character"
	req.References[4].TalentID, req.References[4].Group = 7, TalentGroup(7)
	req.References[4].View, req.References[4].identity = "front", "high cheekbones"
	stream := NewAGUIStream(httptest.NewRecorder())
	const roles = "product,scene,outfit,presenter"
	args := map[string]any{
		"reference_images": ids, "reference_roles": roles, "direction": testVideoDirection,
		"video": "clip", "duration": "5", "target_model": "minimax-h3-v2", "mode": "r2v",
		"brief": "Use the travel size", "source_text": "original voiceover",
	}
	result, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "a", "analyze_video", args)
	if err != nil {
		t.Fatal(err)
	}
	if len(planner.Messages) != 1 || len(planner.Messages[0].Content) != 6 {
		t.Fatalf("expected planner text, sheet and four source images: %d messages", len(planner.Messages))
	}
	parts := planner.Messages[0].Content
	if !strings.HasPrefix(parts[1].ImageURL.URL, "data:image/jpeg") {
		t.Fatal("missing clip contact sheet")
	}
	for i, url := range urls {
		if url != parts[i+2].ImageURL.URL {
			t.Fatalf("planner image %d out of order", i+2)
		}
	}
	direct := strings.Replace(testVideoDirection, "Reference style only:", "Selected reference cues:", 1)
	for _, want := range []string{"Image 2: PRODUCT", "Image 3: SETTING", "Image 4: WARDROBE", "Image 5: PRESENTER", "original voiceover", "Use the travel size", direct, "Preserve the visible setting"} {
		if !strings.Contains(parts[0].Text, want) {
			t.Errorf("missing planner direction %q", want)
		}
	}
	// Simulate retrying an old plan without rerunning the analysis.
	legacy := strings.Replace(strArg(result, "video_prompt"), realTimePerformance, legacyPerformance, 1)
	_, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "v", "generate_video", map[string]any{
		"reference_images": ids, "reference_roles": roles, "model": "minimax-h3-v2",
		"prompt": legacy, "reference_videos": []string{"clip"}, "duration": 5,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(video.ReferenceImages, urls) || len(video.ReferenceVideos) != 1 {
		t.Fatalf("wrong video sources: %v", video.ReferenceImages)
	}
	if !strings.Contains(video.Prompt, "Handheld video") || !strings.Contains(video.Prompt, direct) || strings.Contains(video.Prompt, wearingContinuity) ||
		strings.Count(video.Prompt, "high cheekbones") != 1 || !strings.Contains(video.Prompt, recordingRule) || strings.Contains(video.Prompt, "imitate a person's identity") ||
		!strings.Contains(video.Prompt, "Match each shot's setting") || strings.Contains(video.Prompt, "Replace its products, cast, wardrobe") ||
		strings.Count(video.Prompt, "reference image 4: PRESENTER") != 1 || strings.Contains(video.Prompt, "Image 5") ||
		strings.Contains(video.Prompt, "Images 1, 2 and 3 show the exact product") {
		t.Fatalf("wrong renderer prompt: %s", video.Prompt)
	}
	// Reproduce product + presenter only. The mode selects renderer inputs,
	// not permission to replace the setting, clothing or camera blocking.
	args["reference_images"], args["reference_roles"] = []string{"p", "t"}, "product,presenter"
	args["mode"], args["reference_intent"] = "first_frame", "shots"
	args["direction"] = "Reference style only: cut timing and rhythm. Create all other elements independently. Explicit shot and source instructions take priority.\nShot 1 [0-3s]: Turn.\nShot 2 [3-5s]: Close-up."
	result, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "frame", "analyze_video", args)
	if err != nil {
		t.Fatal(err)
	}
	plan := planner.Messages[0].Content[0].Text
	for _, want := range []string{"Image 2: PRODUCT", "Image 3: PRESENTER", "actual opening surroundings", "Keep hard cuts and location changes", "Spell out each timed cut", "Shot 2 [3-5s]"} {
		if !strings.Contains(plan, want) {
			t.Errorf("missing first-frame instruction %q", want)
		}
	}
	for _, bad := range []string{"Reference style only", "Create all other elements independently", "Never copy products, people, outfits, locations", "preserving its product, cast, wardrobe and environment"} {
		if strings.Contains(plan+strArg(result, "video_prompt")+strArg(result, "first_frame_prompt"), bad) {
			t.Errorf("contradictory shot instruction %q", bad)
		}
	}
	if !strings.Contains(strArg(result, "video_prompt"), "changes in setting") || strings.Contains(strArg(result, "first_frame_prompt"), "Shot 2") {
		t.Error("first frame leaked later shots or video locked to one setting")
	}
	mock := mockEngine(t)
	mock.RustAI = eng.RustAI
	still, err := mock.dispatchTool(t.Context(), stream, req, 1, "", "still", "generate_image", map[string]any{
		"reference_images": args["reference_images"], "reference_roles": args["reference_roles"], "prompt": result["first_frame_prompt"],
	})
	if err != nil {
		t.Fatal(err)
	}
	enginePrompt := strArg(still, "engine_prompt")
	if strings.Count(enginePrompt, "high cheekbones") != 1 || !strings.Contains(enginePrompt, "Image 2: PRESENTER") ||
		strings.Contains(enginePrompt, "Shot 2") || strings.Contains(strArg(result, "video_prompt"), "high cheekbones") {
		t.Errorf("incorrect first-frame binding: %s", enginePrompt)
	}
	args["reference_intent"] = "style"
	if _, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "style", "analyze_video", args); err != nil {
		t.Fatal(err)
	}
	plan = planner.Messages[0].Content[0].Text
	if !strings.Contains(plan, "Reference style only:") || strings.Contains(plan, "Preserve the visible setting") {
		t.Error("explicit style-only request was overridden")
	}
	args["brief"] = "empty planner fixture"
	if _, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "missing", "analyze_video", args); err != errVideoSourceStyle {
		t.Fatalf("empty analysis would discard all style instructions, got %v", err)
	}
	args["mode"], args["reference_intent"] = "r2v", "shots"
	if _, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "missing-direct", "analyze_video", args); err != errVideoSourceStyle {
		t.Fatalf("empty analysis would silently drop the shot plan, got %v", err)
	}

	args["brief"] = "missing billing fixture"
	if _, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "billing", "analyze_video", args); err != errVideoBillingReference {
		t.Fatalf("gateway billing failure was masked as a media error: %v", err)
	}

	// Old real-time graph: only a product photo, no product name, brief,
	// separate outfit or model. The renderer previously kept the old dress.
	const dress = "https://cdn.example.com/dress.png"
	req.References = append(req.References, Reference{ID: "dress", Kind: "image", URL: dress})
	args = map[string]any{
		"video": "clip", "reference_images": []string{"dress"}, "reference_roles": "product",
		"mode": "r2v", "reference_intent": "shots", "duration": 4, "target_model": "minimax-h3-v2",
		"reference_start": 0, "reference_end": 4,
		"direction": "Match this real-time reference interval beat for beat: opening hook structure, cut timing and rhythm, framing and camera movement, product demonstration choreography. Keep pauses, interruptions and gestures in sync. Adapt only the requested sources and dialogue.\nPresenter: Use an original presenter if needed for the demonstration.",
	}
	delete(args, "reference_intent")
	args["brief"] = "unclassified fixture"
	if _, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "unclassified", "analyze_video", args); err != errVideoSourceStyle {
		t.Fatalf("restored graph could render without a product decision: %v", err)
	}
	delete(args, "brief")
	args["reference_intent"] = "shots"
	result, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "dress", "analyze_video", args)
	if err != nil {
		t.Fatal(err)
	}
	plan = planner.Messages[0].Content[0].Text
	for _, want := range []string{"Image 2: PRODUCT", "product_garment", "garment_details", "trim colors", "Only if product_garment is true", "from the first frame through the last frame", "full-color tiles"} {
		if !strings.Contains(plan, want) {
			t.Errorf("missing clothing instruction %q", want)
		}
	}
	const detail = "white ruffled heart bib, pink bow, gold bell and tiered skirt"
	if result["product_garment"] != true || !strings.Contains(strArg(result, "garment_details"), detail) {
		t.Fatalf("missing structured clothing evidence: %v", result["garment_details"])
	}
	_, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "wear", "generate_video", map[string]any{
		"reference_images": args["reference_images"], "reference_roles": "product", "model": "minimax-h3-v2",
		"prompt": result["video_prompt"], "reference_videos": []string{"clip"}, "duration": 4,
		"reference_start": 0, "reference_end": 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(video.ReferenceImages) != 1 || len(video.ReferenceVideos) != 1 || !strings.Contains(video.Prompt, "reference image 1: PRODUCT garment") ||
		!strings.Contains(video.Prompt, "neutral gray") || !strings.Contains(video.Prompt, "natural colors") {
		t.Fatalf("wrong garment dispatch: %.600s", video.Prompt)
	}
	for _, prompt := range []string{video.Prompt, strArg(result, "first_frame_prompt"), strArg(result, "video_prompt")} {
		if !wearsVideoGarment(prompt) || !strings.Contains(prompt, detail) || strings.Contains(prompt, "Image 2") {
			t.Errorf("missing garment or planner tile index leaked into rendering: %.600s", prompt)
		}
		for _, bad := range []string{"Adapt only the requested sources and dialogue.", "do not supply a background or wardrobe", "setting, light and wardrobe", "Replace the source product", "Replace all clothing", "GARMENT SWAP", "WEARING REFERENCE"} {
			if strings.Contains(plan+prompt, bad) {
				t.Errorf("contradictory wardrobe instruction %q", bad)
			}
		}
	}
	delete(args, "reference_start")
	delete(args, "reference_end")
	args["mode"], args["reference_intent"] = "first_frame", "style"
	args["direction"] = "Reference style only: cut timing and rhythm."
	result, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "dress-still", "analyze_video", args)
	if err != nil {
		t.Fatal(err)
	}
	motion := strArg(result, "video_prompt")
	plan = planner.Messages[0].Content[0].Text
	if !wearsVideoGarment(strArg(result, "first_frame_prompt")) || !strings.Contains(motion, detail) || plannedMediaTag.MatchString(motion) ||
		strings.Contains(plan+motion, wearingContinuity) || strings.Contains(motion, "neutral gray") || strings.Contains(plan, "Preserve the visible setting") || strings.Contains(plan, "monochrome motion guide") {
		t.Fatalf("first-frame clothing lost or R2V rules leaked: %.600s", motion)
	}
}

func TestVideoSourceFallbackAndDirectionBudget(t *testing.T) {
	eng := &Engine{Cfg: &config.Config{AIProvider: "mock"}, RustAI: rustai.NewClient("http://127.0.0.1:0", "")}
	req := &StreamRequest{Surface: "board", Source: "node", References: []Reference{
		{ID: "clip", Kind: "video", URL: "https://cdn.example.com/clip.mp4"},
		{ID: "bottle", Kind: "image", URL: "https://cdn.example.com/bottle.png"},
		{ID: "room", Kind: "image", URL: "https://cdn.example.com/room.png"},
	}}
	stream := NewAGUIStream(httptest.NewRecorder())
	direction := testVideoDirection + "\nShot 3 [5-8s]: Action: " + strings.Repeat("轻", 4500) + "close lid"
	args := map[string]any{
		"video": "clip", "reference_images": []string{"bottle", "room"}, "reference_roles": "product,scene",
		"direction": direction, "mode": "first_frame", "duration": 8, "brief": "Compact, for travel",
	}
	result, err := eng.dispatchTool(t.Context(), stream, req, 1, "", "plan", "analyze_video", args)
	if err != nil {
		t.Fatal(err)
	}
	video, still := strArg(result, "video_prompt"), strArg(result, "first_frame_prompt")
	if !strings.Contains(video, direction) || !strings.Contains(video, "Compact, for travel") ||
		plannedMediaTag.MatchString(video) || !strings.Contains(still, "Image 2: SETTING") ||
		strings.Contains(still, "open cap") || strings.Contains(still, "close lid") ||
		result["script"] != "Watch this\nTry it" || result["text"] != still {
		t.Fatal("mock fallback dropped or misassigned directions")
	}
	var compact map[string]any
	if err := json.Unmarshal([]byte(compactToolResult(result, nil)), &compact); err != nil ||
		compact["video_prompt"] != video || compact["first_frame_prompt"] != still {
		t.Fatal("agent handoff lost long motion prompt or opening prompt")
	}
	long := strings.Repeat("R", 10000)
	video, still = videoSources{"product", "scene", "outfit", "presenter"}.prompts(long, long, direction, "r2v", "minimax-h3-v2")
	if !strings.Contains(video, direction) || len([]rune(video)) > 10000 || len([]rune(still)) > 5000 {
		t.Fatal("the generated elaboration displaced user shots or exceeded the model prompt limit")
	}
	args["reference_images"] = []string{"bottle", "bottle"}
	if _, err := eng.dispatchTool(t.Context(), stream, req, 1, "", "dup", "analyze_video", args); err != ErrVideoSourceOrder {
		t.Fatalf("duplicate image was not rejected: %v", err)
	}
	args["reference_images"] = []string{"bottle", "room"}
	if _, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "live", "analyze_video", args); err != errVideoSourceStyle {
		t.Fatalf("non-mock style extraction should stop when there are no frames: %v", err)
	}
	args["direction"] = long
	if err := CheckVideoSources("analyze_video", args, 2, nil); err != errVideoDirectionLength {
		t.Fatalf("oversized custom shot list should be rejected: %v", err)
	}
	pricing := billing.Pricing{Overrides: map[string]float64{"type:vision": 1.7, "type:image": 0.3}}
	if got := eng.ToolFactor(pricing, req, "analyze_video", nil, nil); got != 1.7 {
		t.Fatalf("charged wrong modality for analysis: %v", got)
	}
}

func TestVideoSourceSupportingActorAndWig(t *testing.T) {
	for _, csv := range []string{"product,supporting", "product,supporting,presenter", "product,presenter,supporting,scene", "product,presenter,supporting,supporting", "product,scene,scene,presenter,supporting", "product,presenter,outfit,presenter"} {
		if err := CheckVideoSources("analyze_video", map[string]any{"reference_roles": csv}, len(strings.Split(csv, ",")), nil); err == nil {
			t.Fatalf("accepted invalid cast: %v", csv)
		}
	}
	eng := &Engine{Cfg: &config.Config{AIProvider: "mock"}, RustAI: rustai.NewClient("http://127.0.0.1:0", "")}
	req := &StreamRequest{Surface: "board", Source: "node", References: []Reference{
		{ID: "clip", Kind: "video", URL: "https://cdn.example.com/clip.mp4"},
		{ID: "item", Kind: "image", URL: "https://cdn.example.com/item.png"},
		{ID: "scene", Kind: "image", URL: "https://cdn.example.com/scene.png"},
		{ID: "lead", Kind: "image", URL: "https://cdn.example.com/lead.png"},
		{ID: "friend", Kind: "image", URL: "https://cdn.example.com/friend.png"},
	}}
	for _, tc := range []struct {
		name, brief string
		wig         bool
	}{
		{"商品.jpg", "展示多角度假发", true}, {"wig_views.jpg", "", true}, {"商品.jpg", "A compact travel spray", false},
	} {
		req.References[1].Label = tc.name
		args := map[string]any{"reference_images": []string{"item", "scene", "lead", "friend"}, "reference_roles": "product,scene,presenter,supporting", "brief": tc.brief, "video": "clip", "direction": testVideoDirection, "mode": "r2v"}
		res, err := eng.dispatchTool(t.Context(), NewAGUIStream(httptest.NewRecorder()), req, 1, "", "plan", "analyze_video", args)
		if err != nil {
			t.Fatal(err)
		}
		for _, field := range []string{"video_prompt", "first_frame_prompt"} {
			prompt := strArg(res, field)
			for _, want := range []string{"1: PRODUCT", "Ignore any wearer or mannequin", "Never reproduce the grid", "3: PRESENTER", "4: SUPPORTING ACTOR", "opening only", "Never wear the product"} {
				if !strings.Contains(prompt, want) {
					t.Fatalf("missing %s in %s", want, prompt)
				}
			}
			if strings.Contains(prompt, wigRule) != tc.wig {
				t.Fatalf("incorrect product rule: %s", prompt)
			}
		}
	}
}

func TestGarmentContinuityBindsTagsRemovesTelemetryAndPreservesEdits(t *testing.T) {
	for _, bin := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(bin); err != nil {
			t.Skip(bin + " not installed")
		}
	}
	store := storage.New(t.TempDir(), 8<<20)
	clip, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=pink:s=160x284:d=4:r=12",
		"-c:v", "libx264", "-preset", "ultrafast", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-").Output()
	if err != nil {
		t.Fatal(err)
	}
	ref, err := store.SaveBytes(clip, "mp4", "video/mp4", "lolita.mp4", "imports")
	if err != nil {
		t.Fatal(err)
	}

	const fullDetails = "Pale-blue sleeveless dress with wide straps, a white-ruffled heart-shaped bodice, large pink chest bow, gold bell and white crisscross lacing; a tiered flared skirt has pink gingham ruffles, white trim, two pink bows and white heart-lace edging."
	var plannerText string
	var video rustai.VideoRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/chat/completions":
			var req struct {
				Messages []struct{ Content []struct{ Text string } }
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
			}
			if len(req.Messages) > 0 && len(req.Messages[0].Content) > 0 {
				plannerText = req.Messages[0].Content[0].Text
			}
			resp, _ := json.Marshal(map[string]any{
				"choices": []map[string]any{{
					"message": map[string]any{
						"content": mustJSON(map[string]any{
							"product_garment":    true,
							"garment_details":    fullDetails,
							"script":             "",
							"first_frame_prompt": "Vertical 9:16 mirror selfie wearing the exact pale-blue sleeveless heart-bodice dress with bare shoulders.",
							"video_prompt":       "Vertical 9:16, nonverbal, no dialogue. The presenter wears the pale-blue sleeveless heart-bodice dress with bare shoulders. 0-2s: full-body front view in the pale-blue sleeveless dress. 2-4s: mirror turn showing the pale-blue tiered skirt.",
						}),
					},
				}},
			})
			_, _ = w.Write(resp)
		case "/v1/videos/generations":
			video = rustai.VideoRequest{}
			if err := json.NewDecoder(r.Body).Decode(&video); err != nil {
				t.Error(err)
			}
			_, _ = w.Write([]byte(`{"video_url":"http://127.0.0.1:0/fixture.mp4"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	eng := &Engine{Cfg: &config.Config{AppURL: "https://creator.example.com"}, RustAI: rustai.NewClient(srv.URL, "sk-test"), Storage: store}
	req := &StreamRequest{Surface: "board", Source: "node", References: []Reference{
		{Kind: "video", ID: "clip", URL: ref.URL},
		{Kind: "image", ID: "dress", URL: "https://cdn.example.com/blue-dress.jpg"},
	}}
	stream := NewAGUIStream(httptest.NewRecorder())

	hyjDirection := "Match this real-time reference interval beat for beat: opening hook structure, cut timing and rhythm, framing and camera movement, product demonstration choreography. Keep pauses, interruptions and gestures in sync. Adapt only the requested sources and dialogue.\n" +
		"Presenter: Use an original presenter if needed for the demonstration.\n" +
		plannerShotMetaLine + "\n" +
		"Shot 1 [0-1.667s]: Quiet mix 0-0.12s. Motion peaks 0.133s, 0.9s. Mix peaks 0.23s, 1.13s. Mix pitch over thirds 80/80/80 Hz.\n" +
		"Shot 2 [1.667-3.4s]: Motion peaks 2.5s, 3.233s. Mix peaks 1.897s, 2.937s. Mix pitch over thirds 80/134/134 Hz.\n" +
		"Shot 3 [3.4-4s]: Motion peaks 3.7s. Mix peaks 3.85s."

	res, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "a-hyj", "analyze_video", map[string]any{
		"video": "clip", "reference_images": []string{"dress"}, "reference_roles": "product",
		"mode": "r2v", "duration": 4, "language": "en", "target_model": "sx-minimax-h3-v2",
		"reference_start": 0, "reference_end": 4, "direction": hyjDirection,
	})
	if err != nil {
		t.Fatal(err)
	}

	// The planner sees all telemetry and an already dressed presenter, not a swap.
	for _, want := range []string{"Mix pitch over thirds 80/134/134 Hz.", "Quiet mix 0-0.12s.", "sleeveless/bare shoulders", "Only if product_garment is true", "from the first frame through the last frame", "Preserve the source actions, props"} {
		if !strings.Contains(plannerText, want) {
			t.Errorf("planner missing %q", want)
		}
	}
	if gotDetails := strArg(res, "garment_details"); gotDetails != fullDetails {
		t.Fatalf("garment_details truncated or altered:\n got: %s\nwant: %s", gotDetails, fullDetails)
	}

	// Render video with language="en" (must NOT append "Spoken dialogue / voiceover language" to nonverbal clip).
	_, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "v-hyj", "generate_video", map[string]any{
		"reference_images": []string{"dress"}, "reference_roles": "product",
		"model": "sx-minimax-h3-v2", "prompt": res["video_prompt"], "language": "en",
		"reference_videos": []string{"clip"}, "duration": 4, "reference_start": 0, "reference_end": 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"The lead wears the exact garment from reference image 1 in every shot.",
		"reference video 1 sets shot timing, camera path, poses, hand movements and prop handling.",
		"from the first frame through the last frame",
		"2-4s: mirror turn showing the pale-blue tiered skirt.",
		"Never insert a still",
		"reference image 1: PRODUCT garment.",
		"silhouette, straps or sleeves, exposed skin, colors, trim and hem",
		fullDetails,
		"Shot cuts: 0-1.667s, 1.667-3.4s, 3.4-4s.",
		"Nonverbal visual performance; no spoken dialogue or voiceover.",
	} {
		if !strings.Contains(video.Prompt, want) {
			t.Errorf("video prompt missing %q:\n%s", want, video.Prompt)
		}
	}
	if len(video.ReferenceImages) != 1 || video.ReferenceImages[0] != req.References[1].URL || len(video.ReferenceVideos) != 1 || video.SourceImageURL != "" {
		t.Fatal("ordinary R2V must use the actual product and motion guide, without a new reference or first frame")
	}
	for _, bad := range []string{"GARMENT SWAP", "removing", "Replace the source product", "Replace all clothing", "completely replacing", "look_matches_product", "WEARING REFERENCE"} {
		if strings.Contains(plannerText+video.Prompt, bad) {
			t.Errorf("unexpected direction %q without a fitting photo", bad)
		}
	}
	for _, bad := range []string{
		"Mix pitch over thirds", "Quiet mix", "Mix peaks", "Motion peaks",
		"Shot overrides win", "pronunciation style", "linked syllables",
		"Spoken dialogue / voiceover language:", "check against visible action",
		"heart-lace ed…",
	} {
		if strings.Contains(video.Prompt, bad) {
			t.Errorf("video prompt leaked noise %q:\n%s", bad, video.Prompt)
		}
	}
	stillPrompt := strArg(res, "first_frame_prompt")
	for _, bad := range []string{"Shot cuts:", "Mix pitch over thirds", "Quiet mix", "Mix peaks", "Motion peaks", "Shot overrides win"} {
		if strings.Contains(stillPrompt, bad) {
			t.Errorf("first_frame_prompt leaked shot telemetry %q:\n%s", bad, stillPrompt)
		}
	}

	// Rebinding across Seedance and MiniMax preserves the appearance and timing.
	roles := videoSources{"product"}
	seedance := roles.bind(video.Prompt, "seedance-2.5-flash", true)
	if !strings.Contains(seedance, "from @Image 1 in every shot") || !strings.Contains(seedance, "@Video 1 sets shot timing") || strings.Contains(seedance, "reference image 1") || strings.Contains(seedance, "reference video 1") {
		t.Fatalf("seedance garment rebind leaked minimax tags:\n%s", seedance)
	}
	if roundtrip := roles.bind(seedance, "sx-minimax-h3-v2", true); roundtrip != video.Prompt {
		t.Fatalf("minimax <-> seedance rebind not idempotent")
	}

	// Calling generate_video with a garment prompt lacking "Real-time performance at 1x." must
	// keep wearsVideoGarment true so motionGuide and bindCast NEVER disagree.
	editedGarmentPrompt := garmentDirection("Match this real-time reference interval beat for beat: camera. Replace the source product with the supplied product.\nPresenter: Use an original presenter if needed for the demonstration.", fullDetails) + "\nMirror pose in pale-blue dress."
	_, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "v-edited", "generate_video", map[string]any{
		"reference_images": []string{"dress"}, "reference_roles": "product",
		"model": "sx-minimax-h3-v2", "prompt": editedGarmentPrompt,
		"reference_videos": []string{"clip"}, "duration": 4, "reference_start": 0, "reference_end": 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !wearsVideoGarment(video.Prompt) || !strings.Contains(video.Prompt, wearingState) || strings.Contains(video.Prompt, "Replace ") || !strings.Contains(video.Prompt, "neutral gray") || !strings.Contains(video.Prompt, "Real-time performance at 1x.") {
		t.Fatalf("interval.direct broke wearsVideoGarment / bindCast alignment:\n%s", video.Prompt)
	}

	// Mixed direction: preserve quoted user text and manual Pause/Action beats verbatim while stripping only auto telemetry.
	mixed := "Match this real-time reference interval beat for beat: cut timing and rhythm.\n" +
		plannerShotMetaLine + "\n" +
		"Shot 1 [0-2s]: Quiet mix 0-0.1s. Motion peaks 0.4s. Mix pitch over thirds 80/90/100 Hz.\n" +
		`Shot 2 [2-4s]: Close-up. Action: "Motion peaks at dawn". Pause 2.2-2.5s. Action beats 2.8s. Motion peaks 3.1s. Mix peaks 3.4s. Mix pitch over thirds 120/130/140 Hz. Spoken words (verbatim): "Mix pitch over thirds 80/80/80 Hz."`
	cleaned := renderDirection(mixed)
	for _, want := range []string{
		"Shot 1 [0-2s].",
		`Shot 2 [2-4s]: Close-up. Action: "Motion peaks at dawn". Pause 2.2-2.5s. Action beats 2.8s. Spoken words (verbatim): "Mix pitch over thirds 80/80/80 Hz."`,
	} {
		if !strings.Contains(cleaned, want) {
			t.Errorf("renderDirection dropped user override %q:\n%s", want, cleaned)
		}
	}
	for _, bad := range []string{"Quiet mix 0-0.1s", "Motion peaks 0.4s", "Motion peaks 3.1s", "Mix peaks 3.4s", "120/130/140 Hz"} {
		if strings.Contains(cleaned, bad) {
			t.Errorf("renderDirection kept auto telemetry %q:\n%s", bad, cleaned)
		}
	}

	// Word-boundary trimming never slices the final word in half.
	trimmed := trimWordBoundary("Pale-blue sleeveless dress with white heart-lace edging and pink bows", 50)
	if !strings.HasSuffix(trimmed, "…") || strings.Contains(trimmed, "ed…") || len([]rune(trimmed)) > 50 {
		t.Fatalf("unexpected word-boundary trim: %q", trimmed)
	}
	if renderMotionEvidence("Motion evidence (check against visible action; supplied directions override): Clip seconds. Track camera travel separately from subject turns. Preserve the opening angle, scale change and final framing.") != "" {
		t.Fatal("empty motion evidence boilerplate was not omitted")
	}
	if got := renderMotionEvidence("Motion evidence (check against visible action; supplied directions override): Clip seconds. Use viewer coordinates even for selfies. Keep each hand's entry side, path, contact and release on its own shot. Do not mirror the room, scenery or text. 2.6s: strongest side motion on screen-right; keep the visible gesture there."); !strings.Contains(got, "2.6s: strongest side motion on screen-right") || strings.Contains(got, "check against visible action") {
		t.Fatalf("unexpected renderMotionEvidence: %q", got)
	}
}

func TestKlingPromptCapPreservesTimedShots(t *testing.T) {
	roles := videoSources{"product"}
	body := wearingState + " Product details: Pastel-blue sleeveless dress with heart bodice and pink bows.\n" +
		"Match this real-time reference interval beat for beat: " + strings.Repeat("boilerplate ", 160) + "\n" +
		"Presenter: Use an original presenter if needed.\n" +
		"Shot cuts: 0-1.667s, 1.667-3.4s, 3.4-5.1s, 5.1-8s.\n" +
		"0.000-1.667: Full-length mirror selfie with open lace parasol.\n" +
		"5.100-8.000: Hard cut back to doorway view as umbrella rises.\n" +
		"Motion cues (viewer coordinates, do not mirror): 2.6s: motion right."
	got := roles.bindCast(body, "argolink-video-kling-40-flash", true, nil)
	if n := len([]rune(got)); n > 2400 {
		t.Fatalf("kling prompt exceeded 2400 chars: got %d", n)
	}
	if !strings.Contains(got, "5.100-8.000: Hard cut back to doorway view") {
		t.Fatalf("kling prompt compaction dropped final timed shot:\n%s", got)
	}
	if strings.Contains(got, "Match this real-time reference interval beat for beat:") {
		t.Fatalf("kling prompt compaction kept duplicated planner boilerplate:\n%s", got)
	}
}
