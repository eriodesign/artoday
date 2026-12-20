package flowrun

import "testing"

func TestTypedGraphInputs(t *testing.T) {
	for _, tc := range []struct {
		tool, port, kind, pick string
		valid                  bool
	}{
		{"edit_image", "image", "image", "", true},
		{"edit_image", "prompt_in", "text", "text", true},
		{"edit_image", "prompt_in", "image", "", false},
		{"generate_video", "reference_images", "image", "images", true},
		{"generate_video", "first_frame", "video", "", false},
		{"prompt_template", "texts", "video", "", false},
		{"concat_video", "clips", "text", "", false},
		{"concat_video", "clips", "video", "", true},
		{"concat_video", "audio_source", "video", "", true},
		{"concat_video", "audio_source", "image", "", false},
		{"compose_document", "texts", "text", "text", true},
		{"compose_document", "texts", "text", "images", false},
		{"generate_image", "unknown", "image", "", false},
	} {
		g := Graph{Version: 1, Slots: []Slot{{Key: "s", Kind: tc.kind}}, Nodes: []Node{{Ref: "n", Tool: tc.tool, Inputs: []Input{{Arg: tc.port, From: "slot:s", Pick: tc.pick}}}}}
		if err := g.Validate(func(string) bool { return true }); (err == nil) != tc.valid {
			t.Errorf("%+v failed with %v", tc, err)
		}
	}
}

func TestTypedUpstreamWithoutExecution(t *testing.T) {
	g := Graph{Version: 1, Nodes: []Node{
		{Ref: "upstream", Tool: "generate_text"},
		{Ref: "downstream", Tool: "transform_image", Inputs: []Input{{Arg: "image", From: "node:upstream"}}},
	}}
	if g.Validate(AllowedTool) == nil {
		t.Fatal("unexpected text to image connection")
	}
	g.Nodes[0].Tool = "generate_image"
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
}
