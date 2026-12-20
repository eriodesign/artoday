package flowrun

import (
	"fmt"
	"strings"
)

// The server builds talent generation workflows so clients need no node details.
//   - candidates builds a face, skin and body description and generates four front-facing studio portraits.
//   - views generates each requested angle in parallel, checks identity and retries once on failure.
//   - video starts a turn or motion clip from the frontal view and uses approved views as references.
// handlers.talentAfterItem saves results to the profile even if the browser closes.

// ViewInstructions: camera / pose wording per view. left / right = the side of the image the face points to.
var ViewInstructions = map[string]string{
	"front":         "head and shoulders, facing the camera straight on, eyes looking into the lens, neutral relaxed expression",
	"3q_left":       "head and shoulders, head and body turned about 45 degrees so the face points toward the left side of the image",
	"3q_right":      "head and shoulders, head and body turned about 45 degrees so the face points toward the right side of the image",
	"profile_left":  "head and shoulders, a clean full side profile, the face points to the left side of the image",
	"profile_right": "head and shoulders, a clean full side profile, the face points to the right side of the image",
	"back":          "head and shoulders seen from directly behind: the back of the head, neck and shoulders face the camera",
	"full_body":     "full body standing straight, front view, arms relaxed at the sides, plain black T-shirt and black trousers, simple black shoes",
	"face_closeup":  "tight beauty close-up from forehead to chin, facing the camera, natural detailed skin texture",
	"smile":         "head and shoulders facing the camera with a natural, warm, open smile",
}

// StandardViews is the default identity pack.
var StandardViews = []string{"3q_left", "3q_right", "profile_left", "profile_right", "back", "full_body", "face_closeup", "smile"}

// Keep the face unobstructed across candidates and all angles without adding length to short hair.
func studioHair(baseHair string) string {
	if style := strings.TrimSpace(baseHair); style != "" {
		return "Use this hairstyle: " + style + "."
	}
	return "Sweep all hair back, including bangs. Tie longer hair into a neat low bun at the nape. " +
		"If too short to tie, brush it back without adding length. Keep the forehead, eyebrows, ears and facial contour clear of loose hair."
}

func studioLook(baseHair string) string {
	return "Mid-grey seamless studio backdrop, soft even beauty lighting, plain black crew-neck T-shirt. " + studioHair(baseHair) +
		" Minimal natural makeup, natural skin texture with visible pores, photorealistic, sharp focus, no text, no watermark."
}

// TalentCandidatesGraph: brief → identity spec → 4 front portrait candidates.
func TalentCandidatesGraph(brief string, attrs map[string]any, baseHair, model string) (*Graph, map[string][]Value) {
	var hints []string
	for _, k := range []string{"gender", "age", "heritage", "skin_tone", "face_shape", "body_type", "height"} {
		if v, ok := attrs[k].(string); ok && strings.TrimSpace(v) != "" {
			hints = append(hints, k+": "+strings.TrimSpace(v))
		}
	}
	instr := "Describe this model: " + strings.TrimSpace(brief)
	if len(hints) > 0 {
		instr += "\nRequired attributes — " + strings.Join(hints, "; ")
	}
	gen := map[string]any{"raw": true, "aspect_ratio": "3:4", "resolution": "2K", "count": 4.0,
		"prompt": "Photorealistic studio headshot of a fashion model. Person: {1} Pose: " + ViewInstructions["front"] + ". " + studioLook(baseHair)}
	if model != "" {
		gen["model"] = model
	}
	g := &Graph{
		Version: 1,
		Nodes: []Node{
			{Ref: "spec", Tool: "generate_text", Name: "身份描述", Args: map[string]any{"style": "identity_spec", "instruction": instr}},
			{Ref: "gen", Tool: "generate_image", Name: "正面候选", TextKey: "prompt", Args: gen, Inputs: []Input{{Arg: "prompt_in", From: "node:spec"}}},
		},
		Outputs: map[string]string{"final": "node:gen", "spec": "node:spec"},
	}
	return g, map[string][]Value{}
}

// The photos, not a demographic description, determine the face.
const photoIdentityQuestion = `Image 1 is the primary photo. Use other views of this person only to confirm visible features.
Output one short English paragraph describing distinguishing facial geometry: face width and length, forehead, eye spacing and eyelid folds, brow shape, nose bridge and tip, lips, chin, jawline and visible marks or asymmetries. Include natural skin texture and tone.
Do not guess ethnicity, age, gender or hidden features. Omit hair, cosmetics, outfit, pose and background. Do not idealize or invent details.`

func realStudioLook(baseHair string) string {
	return "Preserve the original hairline, hair colour and natural texture. " + studioHair(baseHair) +
		" Soft even studio lighting, mid-grey background, plain black crew-neck T-shirt. " +
		"Keep the exact facial proportions, eye spacing, eyelids, nose, lips, jawline, natural asymmetry, skin tone, marks and signs of age. " +
		"No beautification, skin smoothing, face reshaping or age change. One photorealistic photo, no text or watermark."
}

// TalentPhotoFrontGraph: front candidates of a REAL person. The person's own photos are the
// identity references and the identity text comes from those photos. The AI-talent path (text
// description → text-to-image) would draw a stranger who merely fits the description.
func TalentPhotoFrontGraph(photos []Value, baseHair, model string) (*Graph, map[string][]Value) {
	gen := map[string]any{"raw": true, "aspect_ratio": "3:4", "resolution": "2K", "count": 4.0,
		"prompt": "Make a studio portrait of the SAME real person. Image 1 is the primary identity reference. " +
			"Use any other photos only to confirm details, never average faces. Retain the subject’s distinctive features through the studio restyling. " +
			"Pose: " + ViewInstructions["front"] + ". " + realStudioLook(baseHair) +
			" Supporting facial observations (photos take precedence for identity only): {1}"}
	if model != "" {
		gen["model"] = model
	}
	g := &Graph{
		Version: 1,
		Slots:   []Slot{{Key: "photo", Kind: "image", Label: "原始照片"}, {Key: "more", Kind: "image", List: true, Label: "其他原始照片"}},
		Nodes: []Node{
			{Ref: "spec", Tool: "analyze_image", Name: "身份描述", Args: map[string]any{"question": photoIdentityQuestion}, Inputs: []Input{
				{Arg: "image", From: "slot:photo"},
				{Arg: "reference_images", Multi: true, From: "slot:more"},
			}},
			{Ref: "gen", Tool: "generate_image", Name: "正面候选", TextKey: "prompt", Args: gen, Inputs: []Input{
				{Arg: "reference_images", Multi: true, From: "slot:photo", Role: "character"},
				{Arg: "reference_images", Multi: true, From: "slot:more", Role: "character"},
				{Arg: "prompt_in", From: "node:spec"},
			}},
		},
		Outputs: map[string]string{"final": "node:gen", "spec": "node:spec"},
	}
	var first, rest []Value
	if len(photos) > 0 {
		first, rest = photos[:1], photos[1:]
	}
	return g, map[string][]Value{"photo": first, "more": rest}
}

// TalentViewsGraph: one item per view. talent_pack supplies the identity refs
// (front + approved views) and the identity text; QA gates on identity.
func TalentViewsGraph(talentID int64, views []string, baseHair, model string, threshold float64, real bool) (*Graph, map[string][]Value, error) {
	var vals []Value
	for _, v := range views {
		ins, ok := ViewInstructions[v]
		if !ok {
			return nil, nil, fmt.Errorf("不支持的视图：%s", v)
		}
		if real && v == "face_closeup" {
			ins = "close-up from forehead to chin, facing the camera, unretouched skin texture"
		}
		vals = append(vals, Value{Kind: "text", Text: ins, Label: v})
	}
	if len(vals) == 0 {
		return nil, nil, fmt.Errorf("请选择要生成的视图")
	}
	look := studioLook(baseHair)
	criteria := "identity is what matters; the pose should match the requested view"
	if real {
		look = realStudioLook(baseHair)
		criteria += ". Compare visible facial geometry and distinctive features across angles. Penalize changes to face shape, age, skin tone or eye spacing, even if the portrait looks flattering."
	}
	gen := map[string]any{"raw": true, "aspect_ratio": "3:4", "resolution": "2K",
		"prompt": "Photorealistic studio photo of {2}. Pose and framing: {1}. " + look}
	if model != "" {
		gen["model"] = model
	}
	g := &Graph{
		Version: 1,
		Slots:   []Slot{{Key: "view", Kind: "text", List: true}},
		Fanout:  []string{"view"},
		Nodes: []Node{
			{Ref: "pack", Tool: "talent_pack", Name: "身份包", Args: map[string]any{"talent_id": float64(talentID), "max_views": 4.0}},
			{Ref: "gen", Tool: "generate_image", Name: "生成视图", TextKey: "prompt", Args: gen, Inputs: []Input{
				{Arg: "reference_images", Multi: true, From: "node:pack", Pick: "images", Role: "character"},
				{Arg: "prompt_in", From: "slot:view"},
				{Arg: "prompt_in", From: "node:pack", Pick: "text"},
			}},
			{Ref: "qa", Tool: "qa_check", Name: "身份质检", Args: map[string]any{"threshold": threshold, "criteria": criteria},
				Gate:   &Gate{RerunFrom: "gen", Max: 1},
				Inputs: []Input{{Arg: "image", From: "node:gen"}, {Arg: "reference_images", Multi: true, From: "node:pack", Pick: "images"}}},
		},
		Outputs: map[string]string{"final": "node:gen", "qa": "node:qa"},
	}
	return g, map[string][]Value{"view": vals}, nil
}

// TalentVideoGraph: 360° turntable or a short motion clip of the talent.
func TalentVideoGraph(talentID int64, kind, model string, duration int) (*Graph, error) {
	prompt := map[string]string{
		"turntable": "The person slowly turns a full 360 degrees in place as if on a turntable, steady locked-off camera, same studio backdrop and lighting, smooth continuous motion.",
		"motion":    "The person smiles naturally and turns the head slightly to the left and right, subtle natural movement, steady camera, same studio backdrop and lighting.",
	}[kind]
	if prompt == "" {
		return nil, fmt.Errorf("不支持的视频类型：%s", kind)
	}
	vid := map[string]any{"prompt": prompt, "duration": float64(max(5, min(10, duration))), "aspect_ratio": "9:16", "generate_audio": false}
	if model != "" {
		vid["model"] = model
	}
	return &Graph{
		Version: 1,
		Nodes: []Node{
			{Ref: "pack", Tool: "talent_pack", Name: "身份包", Args: map[string]any{"talent_id": float64(talentID), "views": []any{"front", "3q_left", "profile_left", "3q_right", "profile_right", "back"}, "max_views": 6.0}},
			{Ref: "video", Tool: "generate_video", Name: map[string]string{"turntable": "360° 转身", "motion": "动作片段"}[kind], Args: vid, Inputs: []Input{
				{Arg: "first_frame", From: "node:pack", Pick: "images"},
				{Arg: "reference_images", Multi: true, From: "node:pack", Pick: "images", Role: "character"},
			}},
		},
		Outputs: map[string]string{"final": "node:video"},
	}, nil
}
