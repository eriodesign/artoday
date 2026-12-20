package agent

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
)

// rank_candidates compares and scores a batch in one vision call against optional references.
// Store the batch scores on individual candidates to avoid one call per image.
func (e *Engine) toolRankCandidates(ctx context.Context, stream *AGUIStream, req *StreamRequest, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	cands := e.resolveRefList(req, args["candidates"])
	if len(cands) < 1 {
		return nil, errors.New("请连接至少一张候选图")
	}
	if len(cands) > 8 {
		cands = cands[:8]
	}
	ref, hasRef := e.firstRefArg(req, args, "reference")
	criteria := firstNonEmpty(strArg(args, "criteria"), strArg(args, "instruction"))
	aspectKey := strArg(args, "aspect")
	aspect, known := transferAspects[aspectKey]
	if !known {
		aspect = transferAspects["custom"]
	}
	model := e.qaModel(req, args)
	ids := make([]string, len(cands))
	for i, c := range cands {
		ids[i] = c.ID
	}
	sourceIDs := append([]string{}, ids...)
	if hasRef && ref.ID != "" {
		sourceIDs = append(sourceIDs, ref.ID)
	}

	if e.isMock(apiKey) {
		scores := make([]map[string]any, 0, len(cands))
		for i := range cands {
			v := math.Round((8.6-float64(i)*0.5)*10) / 10
			scores = append(scores, map[string]any{"id": ids[i], "overall": v, "fidelity": v, "identity": 9.0, "realism": 8.4, "issues": []string{"演示模式：未进行真实评分"}})
		}
		return map[string]any{"kind": "qa", "op": "rank", "scores": scores, "best_id": ids[0], "summary": "演示模式下的示例评分。", "model": "mock-vision", "cost_usd": 0.0, "source_ids": sourceIDs}, nil
	}

	stream.ToolCallProgress(tcID, fmt.Sprintf("正在一次性对比 %d 张候选…", len(cands)), 30)
	var images []string
	var intro strings.Builder
	n := 1
	if hasRef {
		u, err := e.visionImage(ref, 768)
		if err != nil {
			return nil, fmt.Errorf("读取参考图失败：%w", err)
		}
		images = append(images, u)
		intro.WriteString(fmt.Sprintf("Image 1 is the REFERENCE (ground truth for the %s).\n", aspect.en))
		n = 2
	}
	for i, c := range cands {
		u, err := e.visionImage(c, 768)
		if err != nil {
			return nil, fmt.Errorf("读取候选图失败：%w", err)
		}
		images = append(images, u)
		intro.WriteString(fmt.Sprintf("Image %d is CANDIDATE %d.\n", n+i, i+1))
	}
	focus := "overall quality, faithfulness to the request and photorealism"
	if hasRef {
		focus = fmt.Sprintf("how exactly each candidate reproduces the %s of the reference (%s), whether the rest of the subject stays intact, and realism", aspect.en, aspect.spec)
	}
	prompt := fmt.Sprintf(`You are a strict art director comparing generated candidates side by side.
%sJudge %s. Extra criteria from the user: %q
Score every candidate 0-10 (decimals allowed, be harsh and discriminative — avoid giving everyone the same score).
Return ONLY JSON:
{"scores":[{"candidate":1,"overall":n,"fidelity":n,"identity":n,"realism":n,"issues":["简短中文问题"]}, ...],"best":k,"summary_zh":"不超过60字的中文对比结论"}`,
		intro.String(), focus, criteria)

	obj, cost, err := e.visionJSON(ctx, apiKey, model, prompt, images)
	if err != nil {
		return nil, err
	}
	rawScores, _ := obj["scores"].([]any)
	scores := make([]map[string]any, 0, len(cands))
	bestID, bestScore := "", -1.0
	for _, rs := range rawScores {
		m, ok := rs.(map[string]any)
		if !ok {
			continue
		}
		idx := int(floatArg(m, "candidate", 0)) - 1
		if idx < 0 || idx >= len(cands) {
			continue
		}
		overall := clampScore(floatArg(m, "overall", 0))
		scores = append(scores, map[string]any{
			"id":       ids[idx],
			"overall":  overall,
			"fidelity": clampScore(floatArg(m, "fidelity", overall)),
			"identity": clampScore(floatArg(m, "identity", overall)),
			"realism":  clampScore(floatArg(m, "realism", overall)),
			"issues":   nonNilStrings(stringList(m["issues"])),
		})
		if overall > bestScore {
			bestScore, bestID = overall, ids[idx]
		}
	}
	if len(scores) == 0 {
		return nil, errors.New("评分模型没有返回有效结果，请重试")
	}
	return map[string]any{
		"kind":        "qa",
		"op":          "rank",
		"scores":      scores,
		"best_id":     bestID,
		"summary":     strArg(obj, "summary_zh"),
		"model":       model,
		"model_label": e.RustAI.ModelLabel(model),
		"cost_usd":    cost,
		"source_ids":  sourceIDs,
	}, nil
}
