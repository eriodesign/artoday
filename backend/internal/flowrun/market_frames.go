package flowrun

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"

	"creator-backend/internal/agent"
)

// Every output is an independent, ordered shot. Keep role numbers local to
// that shot, including when a scene is omitted or replaced on just one frame.
func validateFrameGraph(req *CreateRequest, id string, spec marketSpec, f map[string]any, count int) error {
	if req.Meta["stage"] != "image" || req.Meta["phase"] != nil || len(req.Graph.Nodes) != count {
		return errors.New("每张输出必须对应一个独立节点")
	}
	curve := spec.Renderer == "curves"
	frames, _ := f["frames"].([]any)
	story, _ := f["story"].(string)
	ratio, _ := f["aspectRatio"].(string)
	res, _ := f["resolution"].(string)
	panorama := spec.Renderer == "panorama"
	views, _ := f["views"].([]any)
	if panorama && (len(views) != count || !slices.Contains(spec.Counts, count) || !slices.Contains(spec.Ratios, ratio)) {
		return errors.New("请检查机位数量和画幅")
	}
	if !panorama && !curve && (len(frames) != count || !slices.Contains(spec.Counts, count) ||
		strings.TrimSpace(story) == "" || len([]rune(story)) > 1200 ||
		!slices.Contains(spec.Ratios, ratio) ||
		!validMarketSize(res, f)) {
		return errors.New("请检查故事、镜头数量、画幅与分辨率")
	}
	used := map[string]bool{}
	finals := make([]string, count)
	for i, node := range req.Graph.Nodes {
		if node.Ref != fmt.Sprintf("screen%d", i+1) || node.Skill != nil || node.Gate != nil || node.Retry != nil {
			return errors.New("镜头顺序或运行配置有误")
		}
		finals[i] = "node:" + node.Ref
		a := node.Args
		for _, key := range []string{"image", "image_url", "reference", "reference_image", "reference_images", "market_screen", "garment_refs"} {
			if _, exists := a[key]; exists {
				return errors.New("请只通过连线设置镜头素材")
			}
		}
		if panorama {
			view, _ := views[i].(map[string]any)
			if node.Tool != "transform_image" || a["operation"] != "panorama" || a["aspect_ratio"] != ratio || len(node.Inputs) != 1 ||
				node.Inputs[0].Arg != "image" || node.Inputs[0].Multi || node.Inputs[0].From != "slot:primary_1" {
				return errors.New("每个机位必须连接同一张全景图并使用所选画幅")
			}
			for _, k := range []string{"yaw", "pitch", "fov"} {
				v, ok := view[k].(float64)
				if !ok || a[k] != v {
					return fmt.Errorf("机位 %d 的参数与表单不一致", i+1)
				}
			}
			if _, err := agent.ParsePanorama(a); err != nil {
				return err
			}
			used["primary_1"] = true
			continue
		}
		if curve {
			slot := fmt.Sprintf("primary_%d", i+1)
			if node.Tool != "transform_image" || a["operation"] != "curves" || len(node.Inputs) != 1 ||
				node.Inputs[0].Arg != "image" || node.Inputs[0].Multi || node.Inputs[0].From != "slot:"+slot {
				return errors.New("调色节点与对应原图不匹配")
			}
			points, _ := f["curve"].([]any)
			if len(points) != 5 {
				return errors.New("需要五个曲线控制点")
			}
			for j, k := range []string{"curve_black", "curve_low", "curve_mid", "curve_high", "curve_white"} {
				y, ok := points[j].(float64)
				if !ok || y < 0 || y > 255 || math.Trunc(y) != y || a[k] != y {
					return errors.New("曲线参数无效或与表单不一致")
				}
			}
			used[slot] = true
			continue
		}
		frame, _ := frames[i].(map[string]any)
		angle, _ := frame["angle"].(string)
		action, _ := frame["action"].(string)
		prompt, _ := a["prompt"].(string)
		if node.Tool != "generate_image" || a["market_app"] != id || a["count"] != float64(1) || a["raw"] != true ||
			a["aspect_ratio"] != ratio || a["resolution"] != res || strings.TrimSpace(action) == "" || len([]rune(action)) > 500 ||
			!slices.Contains([]string{"远景", "平视中景", "近景", "特写", "俯拍", "仰拍", "背影跟拍", "过肩镜头"}, angle) ||
			!strings.HasPrefix(prompt, strings.TrimSpace(story)+"\n机位与景别："+angle+"\n本镜头动作："+strings.TrimSpace(action)+"\n") {
			return fmt.Errorf("镜头 %d 的画面设置与表单不一致", i+1)
		}
		expected, err := agent.StoryOptics(frame)
		if err != nil {
			return err
		}
		if note, err := agent.StoryOptics(a); err != nil || note != expected {
			return fmt.Errorf("镜头 %d 的焦距或光圈与表单不一致", i+1)
		}
		roles, _ := a["market_refs"].([]any)
		seen := map[string]bool{}
		index := 0
		for _, role := range [][2]string{{"model", "model"}, {"aux", "scene"}, {"primary", "primary"}} {
			zone := role[0]
			switch frame[zone] {
			case "off":
				continue
			case "own":
				zone += fmt.Sprint(i + 1)
			case "shared":
				if len(req.Bindings[zone+"_1"]) == 0 {
					continue
				}
			default:
				return errors.New("分镜参考方式无效")
			}
			// A character from 模特库 is one person shown in up to four views (model_1, model_2…).
			keys := []string{zone + "_1"}
			if first := req.Bindings[zone+"_1"]; len(first) == 1 && talentPerson(zone, first[0]) != "" {
				for j := 2; j <= maxTalentViews; j++ {
					next := req.Bindings[fmt.Sprintf("%s_%d", zone, j)]
					if len(next) != 1 || talentPerson(zone, next[0]) != talentPerson(zone, first[0]) {
						break
					}
					keys = append(keys, fmt.Sprintf("%s_%d", zone, j))
				}
			}
			for _, key := range keys {
				values := req.Bindings[key]
				if len(values) != 1 || seen[values[0].URL] || index >= len(roles) || roles[index] != role[1] || index >= len(node.Inputs) ||
					node.Inputs[index].Arg != "reference_images" || !node.Inputs[index].Multi || node.Inputs[index].From != "slot:"+key {
					return fmt.Errorf("镜头 %d 的参考图缺失、重复或顺序有误", i+1)
				}
				seen[values[0].URL] = true
				used[key] = true
				index++
			}
		}
		if index != len(node.Inputs) || index != len(roles) {
			return errors.New("镜头包含未绑定的素材")
		}
	}
	if len(used) != len(req.Bindings) || req.Graph.Outputs["final"] != strings.Join(finals, ",") {
		return errors.New("请检查输入与最终输出顺序")
	}
	for key := range used {
		files := req.Bindings[key]
		if len(files) != 1 || files[0].Kind != "image" || files[0].URL == "" {
			return fmt.Errorf("素材 %s 不可用", key)
		}
	}
	return nil
}
