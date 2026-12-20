package agent

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"creator-backend/internal/rustai"
)

// toolStoryboard（分镜短片）: a text model splits the idea into 2-6 shots, then
// one keyframe per shot is generated with the same character / product
// references so the cast stays consistent. Each keyframe carries its camera &
// motion line, which the video node uses when it turns the batch into clips.

type storyShot struct {
	Title       string `json:"title"`
	ImagePrompt string `json:"image_prompt"`
	Motion      string `json:"motion"`
	Duration    int    `json:"duration"`
}

const storyboardSystem = `You are a film director and storyboard artist. Plan a short video as a sequence of shots and return JSON only:
{"title":"short Chinese title","cast":"precise English visual description of every recurring character / product so they look identical in every frame","look":"English description of the shared visual style: palette, lighting, lens, film stock",
 "shots":[{"title":"Chinese shot name (max 8 characters)","image_prompt":"English keyframe description: framing, subject pose / action, setting, composition","motion":"English description of the camera movement and subject motion during this shot","duration":5}]}
Shots must flow as one continuous story with varied framing (wide / medium / close-up). duration is 4-10 seconds. Never put on-screen text or captions in the keyframes.`

func (e *Engine) planStoryboard(ctx context.Context, apiKey, model, brief string, shots int) (title, cast, look string, plan []storyShot, cost float64, err error) {
	temp := 0.7
	res, err := e.RustAI.ChatCompletion(ctx, apiKey, rustai.ChatRequest{
		Model: model,
		Messages: []rustai.ChatMessage{
			{Role: "system", Content: storyboardSystem},
			{Role: "user", Content: fmt.Sprintf("创意：%s\n镜头数：%d", brief, shots)},
		},
		Temperature: &temp,
	}, nil)
	if err != nil {
		return "", "", "", nil, 0, err
	}
	obj, err := parseJSONObject(res.Text)
	if err != nil {
		return "", "", "", nil, res.CostUSD, errors.New("分镜规划返回格式不正确，请重试")
	}
	arr, _ := obj["shots"].([]any)
	for _, it := range arr {
		m, _ := it.(map[string]any)
		s := storyShot{
			Title:       strArg(m, "title"),
			ImagePrompt: strArg(m, "image_prompt"),
			Motion:      strArg(m, "motion"),
			Duration:    clampInt(intArg(m, "duration", 5), 4, 10),
		}
		if s.ImagePrompt == "" {
			continue
		}
		plan = append(plan, s)
		if len(plan) == shots {
			break
		}
	}
	if len(plan) == 0 {
		return "", "", "", nil, res.CostUSD, errors.New("分镜规划没有返回镜头")
	}
	return strArg(obj, "title"), strArg(obj, "cast"), strArg(obj, "look"), plan, res.CostUSD, nil
}

func (e *Engine) toolStoryboard(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	brief := firstNonEmpty(strArg(args, "brief"), strArg(args, "prompt"))
	if brief == "" {
		return nil, errors.New("请描述短片创意 brief")
	}
	brief = withBrandTone(brief, args)
	n := clampInt(intArg(args, "shots", 4), 2, 6)
	aspect := firstNonEmpty(strArg(args, "aspect_ratio"), req.Preferences.VideoAspectRatio, "16:9")
	model := pickModel(strArg(args, "model"), req.Preferences.ImageModel, e.Cfg.RustAIImageModel, "image/default")
	mkey := e.modelKey(model)
	aspect = clampAspect(aspect, mkey)
	resolution := clampImageResolution("2K", mkey)
	textModel := pickModel(strArg(args, "text_model"), req.Preferences.TextModel, req.Preferences.AgentModel, e.Cfg.RustAITextModel, "auto")
	refs := e.resolveRefList(req, args["reference_images"])
	if limit := e.maxRefsFor(model); len(refs) > limit {
		refs = refs[:limit]
	}

	var title, cast, look string
	var plan []storyShot
	var cost float64
	if e.isMock(apiKey) {
		title, plan = "演示分镜", []storyShot{
			{Title: "开场全景", ImagePrompt: "wide establishing shot", Motion: "slow push-in", Duration: 5},
			{Title: "主角登场", ImagePrompt: "medium shot of the hero", Motion: "tracking shot following the hero", Duration: 5},
			{Title: "细节特写", ImagePrompt: "close-up detail", Motion: "gentle orbit", Duration: 4},
		}[:min(n, 3)]
	} else {
		stream.ToolCallProgress(tcID, "正在规划分镜…", 8)
		var err error
		title, cast, look, plan, cost, err = e.planStoryboard(ctx, apiKey, textModel, brief, n)
		if err != nil {
			return nil, fmt.Errorf("分镜规划（文本模型 %s）：%w", textModel, err)
		}
	}

	var refImgs []string
	for _, r := range refs {
		in, err := e.engineImage(r)
		if err != nil {
			return nil, fmt.Errorf("读取参考图失败：%w", err)
		}
		refImgs = append(refImgs, in)
	}
	preamble := refRolePreamble(req, refs, 0)
	if preamble == "" && len(refs) > 0 {
		preamble = "Use the reference images to keep the characters / products identical in every frame.\n"
	}

	stream.ToolCallProgress(tcID, fmt.Sprintf("正在生成 %d 张关键帧…", len(plan)), 20)
	type frame struct {
		img  persistedImage
		cost float64
		ok   bool
	}
	frames := make([]frame, len(plan))
	sem := make(chan struct{}, 3)
	var wg sync.WaitGroup
	var mu sync.Mutex
	done := 0
	for i, s := range plan {
		wg.Add(1)
		go func(i int, s storyShot) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			defer func() {
				mu.Lock()
				done++
				stream.ToolCallProgress(tcID, fmt.Sprintf("关键帧 %d/%d", done, len(plan)), 20+70*done/len(plan))
				mu.Unlock()
			}()
			if e.isMock(apiKey) {
				if p := e.saveMockArtwork(ctx, userID, req.ProjectID.Int64(), s.Title, aspect, i+1); p.Local != "" {
					frames[i] = frame{img: p, ok: true}
				}
				return
			}
			prompt := fmt.Sprintf("%sStoryboard keyframe %d of %d of one short film. %s", preamble, i+1, len(plan), s.ImagePrompt)
			if cast != "" {
				prompt += "\nCast (identical in every frame): " + cast
			}
			if look != "" {
				prompt += "\nLook: " + look
			}
			prompt += "\nCinematic film still, no on-screen text, no captions, no borders."
			res, err := e.RustAI.GenerateImage(ctx, apiKey, rustai.ImageRequest{
				Model: model, Prompt: prompt, AspectRatio: aspect, Resolution: resolution, N: 1,
				Async: e.Cfg.RustAIImageAsync, ReferenceImages: refImgs,
			}, nil)
			if err != nil {
				return
			}
			if imgs := e.persistGeneratedImages(ctx, userID, req.ProjectID.Int64(), res); len(imgs) > 0 {
				frames[i] = frame{img: imgs[0], cost: res.BillableUSD(), ok: true}
			}
		}(i, s)
	}
	wg.Wait()

	var imgs []persistedImage
	var shots []map[string]any
	for i, f := range frames {
		cost += f.cost
		if !f.ok {
			continue
		}
		imgs = append(imgs, f.img)
		shots = append(shots, map[string]any{"index": i + 1, "title": plan[i].Title, "motion": plan[i].Motion, "duration": plan[i].Duration, "image_prompt": plan[i].ImagePrompt})
	}
	if len(imgs) == 0 {
		return nil, errors.New("关键帧全部生成失败，请稍后重试")
	}
	result := e.imageResult("storyboard", imgs, brief, brief, model, aspect, resolution, cost, refIDs(refs))
	result["title"] = firstNonEmpty(title, "分镜")
	result["shots"] = shots
	if len(imgs) < len(plan) {
		result["summary"] = fmt.Sprintf("%d 个镜头里有 %d 个关键帧生成失败", len(plan), len(plan)-len(imgs))
	}
	return result, nil
}
