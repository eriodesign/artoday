package agent

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
)

// qa_check evaluates identity, product fidelity (color, length, curls, part and volume) and realism in one vision call.
// Return a null identity score for hidden faces. Set mode compares identity and clothing across images.
// Consider the subjective vision score alongside the compositor's measured alignment.

func scoreOf(v any) (float64, bool) {
	f, ok := v.(float64)
	if !ok {
		return 0, false
	}
	return math.Max(0, math.Min(10, math.Round(f*10)/10)), true
}

func (e *Engine) toolQACheck(ctx context.Context, stream *AGUIStream, req *StreamRequest, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	if strArg(args, "mode") == "set" {
		return e.qaSet(ctx, stream, req, apiKey, tcID, args)
	}
	result, ok := e.firstRefArg(req, args, "image")
	if !ok {
		return nil, errors.New("请连接要检查的结果图")
	}
	product, hasProduct := e.firstRefArg(req, args, "product")
	identity := e.resolveRefList(req, args["reference_images"])
	if len(identity) > 4 {
		identity = identity[:4]
	}
	threshold := floatArg(args, "threshold", 6.5)
	focus := firstNonEmpty(strArg(args, "product_focus"), "hair / wig")
	sources := []string{result.ID}
	if hasProduct {
		sources = append(sources, product.ID)
	}

	var obj map[string]any
	var cost float64
	model := e.qaModel(req, args)
	if e.isMock(apiKey) {
		obj = map[string]any{"identity": 8.6, "product": 9.1, "realism": 8.4, "issues": []any{"演示模式：未进行真实质检"}, "summary_zh": "演示模式下的示例评分"}
		model = "mock-vision"
	} else {
		stream.ToolCallProgress(tcID, "正在质检：身份、商品保真、真实感…", 30)
		var images []string
		var intro strings.Builder
		add := func(r resolvedRef, line string) error {
			u, err := e.visionImage(r, 896)
			if err != nil {
				return err
			}
			images = append(images, u)
			intro.WriteString(fmt.Sprintf("Image %d is %s.\n", len(images), line))
			return nil
		}
		if err := add(result, "the RESULT to check"); err != nil {
			return nil, fmt.Errorf("读取结果图失败：%w", err)
		}
		if hasProduct {
			if err := add(product, "the ORIGINAL photo (ground truth for the product: "+focus+")"); err != nil {
				return nil, fmt.Errorf("读取原图失败：%w", err)
			}
		}
		for _, r := range identity {
			if err := add(r, "a reference of the NEW MODEL (ground truth for the person's identity)"); err != nil {
				return nil, fmt.Errorf("读取模特参考失败：%w", err)
			}
		}
		prompt := fmt.Sprintf(`You are a strict e-commerce photo QA reviewer.
%sScore 0-10 (decimals allowed, be harsh):
- identity: does the person in the RESULT match the NEW MODEL references (face structure, eyes, nose, lips, skin tone)? Use null when no new-model reference is given or the face is not visible (back view, face turned away).
- product: does the %s in the RESULT match the ORIGINAL exactly (colour, length, curl / twist pattern, parting, volume, hairline, texture)? Use null when no original is given.
- realism: photorealism; penalise seams, halos, warped hands or fingers, odd eyes, plastic skin, AI artefacts.
Extra criteria: %q
Return ONLY JSON: {"identity":n|null,"product":n|null,"realism":n,"issues":["简短中文问题"],"summary_zh":"不超过50字的中文结论"}`,
			intro.String(), focus, strArg(args, "criteria"))
		var err error
		obj, cost, err = e.visionJSON(ctx, apiKey, model, prompt, images)
		if err != nil {
			return nil, err
		}
	}

	out := map[string]any{"kind": "qa", "op": "qa", "model": model, "model_label": e.RustAI.ModelLabel(model), "cost_usd": cost, "source_ids": sources, "threshold": threshold}
	var sum float64
	var n int
	pass := true
	for _, k := range []string{"identity", "product", "realism"} {
		v, ok := scoreOf(obj[k])
		if !ok || (k == "identity" && len(identity) == 0) || (k == "product" && !hasProduct) {
			out[k] = nil
			continue
		}
		out[k] = v
		sum += v
		n++
		if v < threshold {
			pass = false
		}
	}
	if n > 0 {
		out["overall"] = math.Round(sum/float64(n)*10) / 10
	}
	out["pass"] = pass && n > 0
	out["issues"] = obj["issues"]
	summary, _ := obj["summary_zh"].(string)
	out["summary"] = qaSummary(out, summary)
	return out, nil
}

func qaSummary(out map[string]any, extra string) string {
	part := func(label, k string) string {
		if v, ok := out[k].(float64); ok {
			return fmt.Sprintf("%s %.1f", label, v)
		}
		return label + " —"
	}
	s := strings.Join([]string{part("身份", "identity"), part("商品", "product"), part("真实感", "realism")}, " · ")
	if pass, _ := out["pass"].(bool); !pass {
		s = "未通过 · " + s
	}
	if extra != "" {
		s += "。" + extra
	}
	return s
}

// qaSet compares a whole set of results: same person and same outfit across shots.
func (e *Engine) qaSet(ctx context.Context, stream *AGUIStream, req *StreamRequest, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	cands := e.resolveRefList(req, args["candidates"])
	if len(cands) == 0 {
		cands = e.resolveRefList(req, args["reference_images"])
	}
	if len(cands) < 2 {
		return map[string]any{"kind": "qa", "op": "qa_set", "pass": true, "summary": "只有一张，不需要整组比对", "cost_usd": 0.0}, nil
	}
	if len(cands) > 12 {
		cands = cands[:12]
	}
	if e.isMock(apiKey) {
		return map[string]any{"kind": "qa", "op": "qa_set", "identity": 8.8, "outfit": 9.0, "outliers": []int{}, "pass": true, "summary": "人物 8.8 · 服装 9.0。演示模式：整组一致性示例结论", "cost_usd": 0.0}, nil
	}
	stream.ToolCallProgress(tcID, fmt.Sprintf("正在比对整组 %d 张是否同一人、同一身衣服…", len(cands)), 40)
	var images []string
	for _, c := range cands {
		u, err := e.visionImage(c, 640)
		if err != nil {
			return nil, err
		}
		images = append(images, u)
	}
	prompt := fmt.Sprintf(`These %d images are one scene / photo set (same characters and costumes across consecutive shots). Back views have no visible face — judge them by body, skin and outfit only.
Score 0-10: identity = is it clearly the SAME person(s) in every shot; outfit = same clothing and accessories in every shot.
List the 1-based numbers of shots that break consistency.
Return ONLY JSON: {"identity":n,"outfit":n,"outliers":[k],"summary_zh":"不超过50字的中文结论"}`, len(cands))
	obj, cost, err := e.visionJSON(ctx, apiKey, e.qaModel(req, args), prompt, images)
	if err != nil {
		return nil, err
	}
	threshold := floatArg(args, "threshold", 6.5)
	idv, _ := scoreOf(obj["identity"])
	outv, _ := scoreOf(obj["outfit"])
	summary, _ := obj["summary_zh"].(string)
	pass := idv >= threshold && outv >= threshold
	var outNums []string
	if rawOut, ok := obj["outliers"].([]any); ok {
		for _, v := range rawOut {
			if f, ok := v.(float64); ok && f >= 1 {
				outNums = append(outNums, fmt.Sprintf("#%d", int(f)))
			}
		}
	}
	header := fmt.Sprintf("人物 %.1f · 服装 %.1f", idv, outv)
	if len(outNums) > 0 {
		header += " · 偏差镜 " + strings.Join(outNums, ", ")
	}
	if !pass {
		header = "未通过 · " + header
	}
	if summary != "" {
		header += "。" + summary
	}
	return map[string]any{"kind": "qa", "op": "qa_set", "identity": idv, "outfit": outv, "outliers": obj["outliers"],
		"pass": pass, "summary": header, "cost_usd": cost}, nil
}
