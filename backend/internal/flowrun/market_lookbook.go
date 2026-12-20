package flowrun

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

type lookShot struct {
	ID                int
	View, Pose, Ratio string
}
type photoLook struct {
	ID                                                      int
	Name, Style, Setting, Product, Texture, Styling, Anchor string
	Own                                                     []string
	Shots                                                   []lookShot
}

func (l photoLook) zone(role string) string {
	if l.ID == 1 || !slices.Contains(l.Own, role) {
		return role
	}
	return role + strconv.Itoa(l.ID)
}
func (l photoLook) pose(s lookShot) string {
	return fmt.Sprintf("lookPose%d%d", l.ID, s.ID)
}
func validLookText(text string) bool {
	return strings.TrimSpace(text) == text && utf8.RuneCountInString(text) <= 500
}

// Rebuild the expected bindings from the editable plan. A slot belongs to
// one set or one shot, even when another set uses a copy of the same photo.
func validateLookbook(req *CreateRequest, spec marketSpec, f marketFields, count int) error {
	bad := errors.New("请检查套数、镜头和参考图设置")
	wig := spec.Renderer == "wig"
	presets := marketSpecs["outfit_series"]
	if req.Meta["stage"] != "image" || req.Meta["phase"] != nil || !slices.Contains(spec.Ratios, f.text("aspectRatio")) ||
		!validMarketSize(f.text("resolution"), f) || len(req.Graph.Nodes) != count {
		return bad
	}
	var looks []photoLook
	data, err := json.Marshal(f["looks"])
	if err != nil {
		return bad
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if dec.Decode(&looks) != nil || len(looks) < 1 || len(looks) > 4 || looks[0].ID != 1 {
		return bad
	}

	roles, _ := f["assetRoles"].(map[string]any)
	wantRoles := map[string]any{"reference": []any{}, "auxiliary": []any{}}
	sizes := make(map[string]int)
	nextSlot := 0
	checkZone := func(zone string, max int, required, model bool) bool {
		key := zone
		if key == "aux" {
			key = "auxiliary"
		}
		var keys []any
		for i := 1; i <= max; i++ {
			slot := zone + "_" + strconv.Itoa(i)
			files, exists := req.Bindings[slot]
			if !exists {
				break
			}
			if nextSlot >= len(req.Graph.Slots) || req.Graph.Slots[nextSlot].Key != slot || req.Graph.Slots[nextSlot].Kind != "image" ||
				len(files) != 1 || files[0].Kind != "image" || files[0].URL == "" ||
				files[0].TalentID.Int64() > 0 && (!model || files[0].View != "front") {
				return false
			}
			nextSlot++
			keys = append(keys, slot)
		}
		sizes[zone] = len(keys)
		if len(keys) > 0 {
			wantRoles[key] = keys
		}
		return len(keys) > 0 || !required
	}
	frontViews := []string{"front", "portrait", "angle", "walk", "seated"}
	seen := map[int]bool{}
	total := 0
	for _, l := range looks {
		if !validLookText(l.Name) || utf8.RuneCountInString(l.Name) > 40 || seen[l.ID] || l.ID < 1 || l.ID > 4 || l.Own == nil || (l.ID == 1 && len(l.Own) > 0) ||
			len(l.Shots) < 1 || len(l.Shots) > 6 || (l.Anchor != "" && (len(looks) != 1 || (l.Anchor != "all" && l.Anchor != "look"))) {
			return bad
		}
		seen[l.ID] = true
		total += len(l.Shots)
		owned := 0
		for _, role := range []string{"primary", "model", "aux", "place"} {
			if l.ID != 1 {
				if l.zone(role) == role {
					continue
				}
				owned++
			}
			max := 1
			if role == "primary" {
				max = spec.Limits[role]
			}
			if !checkZone(l.zone(role), max, role == "primary" || role == "model", role == "model") {
				return bad
			}
		}
		if owned != len(l.Own) || !validLookText(l.Product) || !validLookText(l.Styling) || !validLookText(l.Setting) ||
			!slices.Contains(presets.LookStyles, l.Style) {
			return bad
		}
		if l.ID != 1 && l.zone("primary") == "primary" {
			if l.Texture != "" || l.Product != "" {
				return bad
			}
		} else if (wig && !slices.Contains(spec.Enums["texture"], l.Texture)) || (!wig && l.Texture != "") {
			return bad
		}
		if l.ID != 1 && l.zone("aux") == "aux" && l.Styling != "" {
			return bad
		}
		if l.ID != 1 && l.zone("place") == "place" {
			if l.Setting != "" || l.Style != looks[0].Style {
				return bad
			}
		} else if l.Style == "custom" && sizes[l.zone("place")] == 0 && l.Setting == "" {
			return errors.New("请描述场景或添加场景参考图")
		}
		shots := map[int]bool{}
		for j, s := range l.Shots {
			if shots[s.ID] || s.ID < 1 || s.ID > 6 || !slices.Contains(presets.LookViews, s.View) ||
				(wig && (s.View == "fit" || s.View == "detail")) || (!wig && (s.View == "roots" || s.View == "ends")) ||
				(j == 0 && len(l.Shots) > 1 && !slices.Contains(frontViews, s.View)) ||
				!validLookText(s.Pose) || (s.Ratio != "" && !slices.Contains(spec.Ratios, s.Ratio)) ||
				!checkZone(l.pose(s), 1, false, false) {
				return bad
			}
			shots[s.ID] = true
		}
		if l.Anchor != "" && !checkZone("lookAnchor", 1, true, false) {
			return bad
		}
	}
	if total != count || nextSlot != len(req.Bindings) || nextSlot != len(req.Graph.Slots) || !reflect.DeepEqual(wantRoles, roles) {
		return bad
	}

	var finals []string
	for g, l := range looks {
		source := func(role string) photoLook {
			if l.zone(role) == role {
				return looks[0]
			}
			return l
		}
		primary, aux, place := l.zone("primary"), l.zone("aux"), l.zone("place")
		start := len(finals) + 1
		for j, shot := range l.Shots {
			continuity, anchor := "none", ""
			switch {
			case j == 0 && l.Anchor != "":
				continuity, anchor = l.Anchor, "slot:lookAnchor_1"
			case j > 0:
				continuity, anchor = "all", fmt.Sprintf("node:screen%d", start)
			case g > 0 && slices.Contains(frontViews, looks[0].Shots[0].View) && primary == "primary" && l.zone("model") == "model" && aux == "aux":
				continuity, anchor = "all", "node:screen1"
				if place != "place" {
					continuity = "look"
				}
			}
			expected := map[string]any{
				"lookbook": true, "continuity": continuity, "style": l.Style, "view": shot.View, "photos": strconv.Itoa(sizes[primary]),
				"product": source("primary").Product, "styling": source("aux").Styling, "setting": source("place").Setting,
				"pose": shot.Pose, "outfitRef": sizes[aux] > 0, "settingRef": sizes[place] > 0, "poseRef": sizes[l.pose(shot)] > 0,
			}
			if wig {
				expected["texture"] = source("primary").Texture
			}
			var refs []any
			var links []string
			add := func(role, from string) { refs = append(refs, role); links = append(links, from) }
			if anchor != "" {
				add("anchor", anchor)
			} else {
				add("primary_1", "slot:"+primary+"_1")
			}
			add("model_1", "slot:"+l.zone("model")+"_1")
			if anchor != "" {
				add("primary_1", "slot:"+primary+"_1")
			}
			for k := 2; k <= sizes[primary]; k++ {
				suffix := "_" + strconv.Itoa(k)
				add("primary"+suffix, "slot:"+primary+suffix)
			}
			if anchor == "" && sizes[aux] > 0 {
				add("aux_1", "slot:"+aux+"_1")
			}
			if sizes[place] > 0 {
				add("wigSetting", "slot:"+place+"_1")
			}
			if sizes[l.pose(shot)] > 0 {
				add("wigPose", "slot:"+l.pose(shot)+"_1")
			}
			if anchor != "" && sizes[aux] > 0 {
				add("wigOutfit", "slot:"+aux+"_1")
			}
			node := req.Graph.Nodes[len(finals)]
			ratio := shot.Ratio
			if ratio == "" {
				ratio = f.text("aspectRatio")
			}
			a := node.Args
			if node.Ref != fmt.Sprintf("screen%d", len(finals)+1) || node.Tool != "edit_image" || node.Skill != nil || node.Gate != nil || node.Retry != nil ||
				len(a) != 10 || a["market_app"] != req.Meta["workflow"] || a["mode"] != "edit" || a["raw"] != true || a["count"] != float64(1) ||
				a["model"] != f.text("modelId") || a["aspect_ratio"] != ratio || a["resolution"] != f.text("resolution") ||
				marketFields(a).text("instruction") == "" || !reflect.DeepEqual(a["market_fields"], expected) ||
				!reflect.DeepEqual(a["market_refs"], refs) || len(node.Inputs) != len(links) {
				return bad
			}
			used := map[string]bool{}
			for k, from := range links {
				link := node.Inputs[k]
				arg := "image"
				if k > 0 {
					arg = "reference_images"
				}
				if link.Arg != arg || link.Multi != (k > 0) || link.From != from || link.Pick != "" || link.Role != "" {
					return bad
				}
				if key, ok := strings.CutPrefix(from, "slot:"); ok {
					url := req.Bindings[key][0].URL
					if used[url] {
						return bad
					}
					used[url] = true
				}
			}
			finals = append(finals, "node:"+node.Ref)
		}
	}
	if len(req.Graph.Outputs) != 1 || req.Graph.Outputs["final"] != strings.Join(finals, ",") {
		return bad
	}
	return nil
}
