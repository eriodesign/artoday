package flowrun

import (
	"strings"
	"testing"
)

func TestDirectorNotesDoNotModifyInput(t *testing.T) {
	args := map[string]any{"text_mode": "director", "light": " 柔光 ", "composition": "居中", "composition_off": true, "mood": "安静"}
	text, err := renderText(args, []string{"与原画一致"})
	if err != nil || text != "与原画一致\n光线：柔光\n情绪：安静" {
		t.Fatal(text, err)
	}
	if filled := FillTemplate("画面 {1}", []string{text}); filled != "画面 "+text {
		t.Fatal(filled)
	}
	args["light_off"] = true
	args["mood_off"] = true
	if _, err := renderText(args, nil); err == nil {
		t.Fatal("empty note must not create a paid downstream call")
	}
	if v, err := renderText(args, []string{"原始文本"}); err != nil || v != "原始文本" {
		t.Fatal(v, err)
	}
	if args["composition"] != "居中" {
		t.Fatal("lost disabled content")
	}
}

func TestStoryFrameWiring(t *testing.T) {
	frame := map[string]any{"model": "shared", "primary": "own", "aux": "off", "angle": "俯拍", "action": "展开手袋"}
	f := map[string]any{"imageCount": 1.0, "frames": []any{frame}, "story": "雪地", "aspectRatio": "4:5", "resolution": "2K"}
	args := map[string]any{"market_app": "story_frames", "count": 1.0, "raw": true, "resolution": "2K", "aspect_ratio": "4:5",
		"prompt": "雪地\n机位与景别：俯拍\n本镜头动作：展开手袋\n单一画面", "market_refs": []any{"model", "primary"}}
	req := CreateRequest{AppID: "market:story_frames", Meta: map[string]any{"workflow": "story_frames", "input": f, "stage": "image"},
		Bindings: map[string][]Value{"model_1": {{Kind: "image", URL: "/storage/a.png"}}, "primary1_1": {{Kind: "image", URL: "/storage/b.png"}}}}
	req.Graph.Nodes = []Node{{Ref: "screen1", Tool: "generate_image", Args: args, Inputs: []Input{{Arg: "reference_images", Multi: true, From: "slot:model_1"}, {Arg: "reference_images", Multi: true, From: "slot:primary1_1"}}}}
	req.Graph.Outputs = map[string]string{"final": "node:screen1"}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	_, refs, _, err := buildArgs(&req.Graph.Nodes[0], req.Bindings, nil, nil)
	if err != nil || len(refs) != 2 || !strings.Contains(refs[1].URL, "b.png") {
		t.Fatal(refs, err)
	}
	for key, value := range map[string]any{"market_refs": []any{"primary", "model"}, "count": 2.0, "prompt": "另一个镜头", "image_url": "bad", "aspect_ratio": "3:4"} {
		old, exists := args[key]
		args[key] = value
		if validateMarket(&req) == nil {
			t.Errorf("accepted mismatched %s", key)
		}
		if exists {
			args[key] = old
		} else {
			delete(args, key)
		}
	}
	args["focal_mm"] = "85"
	if validateMarket(&req) == nil {
		t.Fatal("unmatched lens override")
	}
	frame["focal_mm"] = "85"
	frame["aperture"], args["aperture"] = "1.8", "1.8"
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	args["aperture"], frame["aperture"] = "7", "7"
	if validateMarket(&req) == nil {
		t.Fatal("unsupported aperture")
	}
	frame["aperture"], args["aperture"] = "auto", "auto"
	frame["primary"] = "off"
	if validateMarket(&req) == nil {
		t.Fatal("disabled prop leaked into the graph")
	}
	frame["model"] = "off"
	req.Graph.Nodes[0].Inputs = nil
	args["market_refs"] = []any{}
	req.Bindings = nil
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
}

func TestToneCurveValidationAndCost(t *testing.T) {
	points := []any{0.0, 48.0, 128.0, 208.0, 255.0}
	f := map[string]any{"imageCount": 1.0, "curve": points}
	args := map[string]any{"operation": "curves", "curve_black": 0.0, "curve_low": 48.0, "curve_mid": 128.0, "curve_high": 208.0, "curve_white": 255.0}
	req := CreateRequest{AppID: "market:tone_curve", Meta: map[string]any{"workflow": "tone_curve", "input": f, "stage": "image"},
		Bindings: map[string][]Value{"primary_1": {{Kind: "image", URL: "/storage/a.png"}}}}
	req.Graph.Nodes = []Node{{Ref: "screen1", Tool: "transform_image", Args: args, Inputs: []Input{{Arg: "image", From: "slot:primary_1"}}}}
	req.Graph.Outputs = map[string]string{"final": "node:screen1"}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	if usd, _ := toolCost(&req.Graph.Nodes[0]); usd != 0 {
		t.Fatal(usd)
	}
	for _, value := range []any{256.0, -1.0, 99.9, "broken"} {
		args["curve_mid"], points[2] = value, value
		if validateMarket(&req) == nil {
			t.Fatal("accepted invalid curve", value)
		}
	}
	points[2], args["curve_mid"] = 128.0, 127.0
	if validateMarket(&req) == nil {
		t.Fatal("accepted diverging curve")
	}
	args["curve_mid"] = 128.0
	req.Graph.Nodes[0].Tool = "generate_image"
	if validateMarket(&req) == nil {
		t.Fatal("accepted a paid generation node in the free app")
	}
}

func TestPanoramaMustMatchEachView(t *testing.T) {
	view := map[string]any{"yaw": 90.0, "pitch": -12.0, "fov": 72.0}
	fields := map[string]any{"imageCount": 1.0, "aspectRatio": "16:9", "views": []any{view}}
	args := map[string]any{"operation": "panorama", "aspect_ratio": "16:9", "yaw": 90.0, "pitch": -12.0, "fov": 72.0}
	req := CreateRequest{AppID: "market:panorama", Meta: map[string]any{"workflow": "panorama", "input": fields, "stage": "image"},
		Bindings: map[string][]Value{"primary_1": {{Kind: "image", URL: "/storage/a.png"}}}}
	req.Graph.Nodes = []Node{{Ref: "screen1", Tool: "transform_image", Args: args, Inputs: []Input{{Arg: "image", From: "slot:primary_1"}}}}
	req.Graph.Outputs = map[string]string{"final": "node:screen1"}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	if usd, _ := toolCost(&req.Graph.Nodes[0]); usd != 0 {
		t.Fatal(usd)
	}
	invalid := func(why string) {
		t.Helper()
		if validateMarket(&req) == nil {
			t.Fatal("accepted", why)
		}
	}
	fields["imageCount"] = 2.0
	invalid("wrong view count")
	fields["imageCount"] = 1.0
	args["yaw"] = 42.0
	invalid("mismatched yaw")
	args["yaw"], view["yaw"] = 181.0, 181.0
	invalid("invalid yaw")
	args["yaw"], view["yaw"] = 90.0, 90.0
	args["aspect_ratio"] = "9:16"
	invalid("mismatched ratio")
	args["aspect_ratio"] = "16:9"
	req.Graph.Nodes[0].Inputs[0].From = "slot:primary_2"
	invalid("wrong panorama")
	req.Graph.Nodes[0].Inputs[0].From = "slot:primary_1"
	req.Graph.Nodes[0].Tool = "generate_image"
	invalid("paid tool")
}
