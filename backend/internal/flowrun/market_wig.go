package flowrun

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"
)

// A studio portrait either feeds every scene directly or is supplied as
// the approved first image. Never accept a chain of scene-to-scene edits.
func validateWigGraph(req *CreateRequest, spec marketSpec, f marketFields, count int) error {
	phase, _ := req.Meta["phase"].(string)
	scenes, ok := f["scenes"].([]any)
	notes, validNotes := f["sceneNotes"].(map[string]any)
	wigNotes, validWig := f["wigNotes"].(string)
	// Old clients omitted the setting in both the form and its studio node.
	_, hasGaze := f["studioGaze"]
	gaze, validGaze := f["studioGaze"].(string)
	if hasGaze && (!validGaze || !slices.Contains(spec.WigStudioGazes, gaze)) {
		return errors.New("请检查假发穿戴的场景、画幅与分辨率")
	}
	if !ok || !validNotes || !validWig || utf8.RuneCountInString(wigNotes) > 500 ||
		req.Meta["stage"] != "image" || !slices.Contains(spec.Counts, count) || len(scenes)+1 != count ||
		!slices.Contains(spec.Ratios, f.text("aspectRatio")) || !validMarketSize(f.text("resolution"), f) ||
		(req.Meta["phase"] != nil && (count < 2 || (phase != "first" && phase != "rest"))) {
		return errors.New("请检查假发穿戴的场景、画幅与分辨率")
	}
	chosen := map[string]string{}
	for _, value := range scenes {
		key, _ := value.(string)
		base, suffix, copy := strings.Cut(key, "~")
		if !slices.Contains(spec.WigScenes, base) || chosen[key] != "" ||
			(copy && (len(suffix) != 1 || suffix[0] < '2' || suffix[0] > '5')) {
			return errors.New("最多追加 5 个镜头")
		}
		chosen[key] = base
	}
	for key, value := range notes {
		note, ok := value.(string)
		if !ok || chosen[key] == "" || utf8.RuneCountInString(note) > 500 {
			return errors.New("请填写自定义场景，每个场景最多 500 字")
		}
	}
	// Form directions are indexed by shot. Each node receives only its own text.
	directions := map[string]marketFields{}
	for _, name := range []string{"wigSetting", "wigPose", "wigOutfit"} {
		if raw, exists := f[name]; exists {
			values, ok := raw.(map[string]any)
			if !ok {
				return errors.New("假发穿戴节点与表单不一致")
			}
			for key, value := range values {
				text, ok := value.(string)
				if !ok || strings.TrimSpace(text) == "" || utf8.RuneCountInString(text) > 500 ||
					(key != "studio" && chosen[key] == "") {
					return errors.New("假发穿戴节点与表单不一致")
				}
			}
			directions[name] = values
		}
	}
	wardrobe := f.text("wardrobe")
	hasOutfit := directions["wigOutfit"].text("studio") != ""
	if (wardrobe == "custom") != hasOutfit {
		return errors.New("请描述整组穿搭")
	}
	adjustment := f.text("wigWardrobeNotes")
	if _, exists := f["wigWardrobeNotes"]; exists && (wardrobe != "reference" || adjustment == "" || utf8.RuneCountInString(adjustment) > 500) {
		return errors.New("假发穿戴节点与表单不一致")
	}
	studio := []string{"primary_1", "model_1"}
	if wardrobe == "reference" {
		studio = append(studio, "aux_1")
	}
	// Store all selected sources for proof/reuse. Scope the additional inputs to
	// their own node, even when a copied shot uses the same image again.
	slots := slices.Clone(studio)
	type reference struct{ role, slot string }
	extras := map[string][]reference{}
	assetRoles, _ := f["assetRoles"].(map[string]any)
	shots := []string{"studio"}
	for _, value := range scenes {
		shots = append(shots, value.(string))
	}
	for _, key := range shots {
		hasDirection := marketFields(notes).text(key) != ""
		for _, role := range []string{"wigSetting", "wigPose", "wigOutfit"} {
			if key == "studio" && role == "wigOutfit" {
				continue
			}
			hasDirection = hasDirection || directions[role].text(key) != ""
			zone := role + strings.ReplaceAll(key, "~", "")
			slot := zone + "_1"
			_, bound := req.Bindings[slot]
			raw, declared := assetRoles[zone]
			if !declared && !bound {
				continue
			}
			ids, ok := raw.([]any)
			if !bound || !ok || len(ids) != 1 || ids[0] != slot {
				return errors.New("假发穿戴节点与表单不一致")
			}
			slots = append(slots, slot)
			extras[key] = append(extras[key], reference{role, slot})
			hasDirection = true
		}
		if chosen[key] == "custom" && !hasDirection {
			return errors.New("请填写自定义场景，每个场景最多 500 字")
		}
	}
	for zone := range assetRoles {
		if strings.HasPrefix(zone, "wig") && !slices.Contains(slots, zone+"_1") {
			return errors.New("假发穿戴节点与表单不一致")
		}
	}
	anchor := "anchor"
	first, last := 1, count
	switch phase {
	case "first":
		last = 1
	case "rest":
		first, anchor = 2, "anchor_1"
		slots = append(slots, anchor)
	}
	if len(req.Graph.Nodes) != last-first+1 || len(req.Bindings) != len(slots) || len(req.Graph.Slots) != len(slots) {
		return errors.New("请检查假发、模特和定妆照的连线")
	}
	seen := map[string]bool{}
	for i, key := range slots {
		files := req.Bindings[key]
		slot := req.Graph.Slots[i]
		if slot.Key != key || slot.Kind != "image" || len(files) != 1 || files[0].Kind != "image" ||
			files[0].URL == "" || (!strings.HasPrefix(key, "wig") && seen[files[0].URL]) {
			return errors.New("请检查假发、模特和定妆照的连线")
		}
		if files[0].TalentID.Int64() > 0 && (key != "model_1" || files[0].View != "front") {
			return errors.New("请选择一张已确认的模特正面照")
		}
		if !strings.HasPrefix(key, "wig") {
			seen[files[0].URL] = true
		}
	}

	for _, key := range shots {
		used := map[string]bool{}
		base := studio
		if key != "studio" {
			base = []string{"primary_1", "model_1", anchor}
		}
		for _, slot := range base {
			if slot != "anchor" {
				used[req.Bindings[slot][0].URL] = true
			}
		}
		for _, extra := range extras[key] {
			url := req.Bindings[extra.slot][0].URL
			if used[url] {
				return errors.New("请检查假发、模特和定妆照的连线")
			}
			used[url] = true
		}
	}
	finals := make([]string, len(req.Graph.Nodes))
	for i, node := range req.Graph.Nodes {
		number := first + i
		keys := studio
		if number > 1 {
			keys = []string{anchor, "model_1", "primary_1"}
		}
		args := node.Args
		fields, _ := args["market_fields"].(map[string]any)
		if fields["texture"] != f.text("texture") || fields["wigNotes"] != wigNotes {
			return errors.New("假发穿戴节点与表单不一致")
		}
		key, want := "studio", 3
		if number == 1 {
			if adjustment != "" {
				want++
				if fields["wigWardrobeNotes"] != adjustment {
					return errors.New("假发穿戴节点与表单不一致")
				}
			}
			if hasGaze {
				want++
			}
			if fields["wardrobe"] != f.text("wardrobe") || fields["studioGaze"] != f["studioGaze"] {
				return errors.New("假发穿戴节点与表单不一致")
			}
		} else {
			key, want = scenes[number-2].(string), 4
			if fields["scenes"] != chosen[key] || fields["sceneNotes"] != marketFields(notes).text(key) {
				return errors.New("假发穿戴节点与表单不一致")
			}
		}
		for name, values := range directions {
			if text := values.text(key); text != "" {
				want++
				if fields[name] != text {
					return errors.New("假发穿戴节点与表单不一致")
				}
			}
		}
		expectedRoles := slices.Clone(keys)
		keys = slices.Clone(keys)
		for _, extra := range extras[key] {
			want++
			if fields[extra.role+"Ref"] != true {
				return errors.New("假发穿戴节点与表单不一致")
			}
			expectedRoles = append(expectedRoles, extra.role)
			keys = append(keys, extra.slot)
		}
		if len(fields) != want {
			return errors.New("假发穿戴节点与表单不一致")
		}
		roles, _ := args["market_refs"].([]any)
		instruction, _ := args["instruction"].(string)
		if node.Ref != fmt.Sprintf("screen%d", number) || node.Tool != "edit_image" ||
			node.Skill != nil || node.Gate != nil || node.Retry != nil ||
			args["market_app"] != "wig_tryon" || args["mode"] != "edit" || args["raw"] != true ||
			args["count"] != float64(1) || args["model"] != f.text("modelId") ||
			args["aspect_ratio"] != f.text("aspectRatio") || args["resolution"] != f.text("resolution") ||
			len(roles) != len(keys) || len(node.Inputs) != len(keys) || strings.TrimSpace(instruction) == "" {
			return errors.New("假发穿戴节点与表单不一致")
		}
		for key := range args {
			switch key {
			case "market_fields", "market_refs", "market_app", "mode", "raw", "count", "model", "aspect_ratio", "resolution", "instruction":
			default:
				return errors.New("请只通过连线设置镜头素材")
			}
		}
		for j, key := range keys {
			arg, from := "reference_images", "slot:"+key
			if j == 0 {
				arg = "image"
			}
			if key == "anchor" {
				from = "node:screen1"
			}
			link := node.Inputs[j]
			if roles[j] != expectedRoles[j] || link.Arg != arg || link.Multi != (j > 0) || link.From != from || link.Pick != "" || link.Role != "" {
				return errors.New("请检查假发、模特和定妆照的连线")
			}
		}
		finals[i] = "node:" + node.Ref
	}
	if req.Graph.Outputs["final"] != strings.Join(finals, ",") {
		return errors.New("请检查输入与最终输出顺序")
	}
	return nil
}
