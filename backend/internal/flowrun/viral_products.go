package flowrun

import (
	"errors"
	"slices"
	"strings"

	"creator-backend/internal/agent"
)

var errViralClassification = errors.New("商品的服装识别结果缺失或分段不一致，未提交视频生成。请检查商品图并重新拆解")

// checkVideoSources validates each pair's wires at submission. At execution
// the actual item, expanded talent packs and the planners' decisions are known.
// Check the entire take list before launching even the first paid renderer.
func (g *Graph) checkViralRenders(ready []*Node, inputs map[string][]Value, done map[string]*Step, patches map[string]map[string]any) ([]*Node, error) {
	if !slices.ContainsFunc(ready, func(n *Node) bool { return n.Tool == "generate_video" }) {
		return ready, nil
	}
	kind, ref := parseFrom(g.Outputs["final"])
	final := g.node(ref)
	if kind != "node" || final == nil {
		return ready, nil
	}
	videos := []*Node{final}
	if final.Tool == "concat_video" && final.Args["viral_durations"] != nil {
		videos = nil
		for _, in := range final.Inputs {
			if in.Arg != "clips" {
				continue
			}
			_, ref := parseFrom(in.From)
			videos = append(videos, g.node(ref))
		}
	}
	if !slices.ContainsFunc(ready, func(n *Node) bool { return slices.Contains(videos, n) }) {
		return ready, nil
	}

	plans := make([]*Node, len(videos))
	var pending, assigned bool
	for i, video := range videos {
		if video == nil || video.Tool != "generate_video" {
			return ready, nil
		}
		for _, in := range video.Inputs {
			if kind, ref := parseFrom(in.From); in.Arg == "prompt_in" && kind == "node" {
				plans[i] = g.node(ref)
			}
		}
		plan := plans[i]
		if plan == nil || plan.Tool != "analyze_video" {
			return ready, nil
		}
		args := rowQuoteNode(plan, nil, patches).Args
		if args["mode"] == "first_frame" {
			return ready, nil
		}
		roles, _ := args["reference_roles"].(string)
		assigned = assigned || strings.TrimSpace(roles) != ""
		pending = pending || done[plan.Ref] == nil
	}
	if !assigned {
		return ready, nil
	}
	// A resumed item can have one finished analysis while another is still
	// queued. Never run its video in parallel with the missing analysis.
	if pending {
		others := slices.DeleteFunc(ready, func(n *Node) bool { return slices.Contains(videos, n) })
		if len(others) == 0 {
			return nil, errViralJoin
		}
		return others, nil
	}

	var product []string
	var sharedLook, sharedRole string
	var garment bool
	var hasFeatured bool
	for i, plan := range plans {
		if rowQuoteNode(plan, nil, patches).Args["product_state"] == "before" {
			continue
		}
		result := done[plan.Ref].Result
		wear, ok := result["product_garment"].(bool)
		if !ok || hasFeatured && garment != wear {
			return nil, errViralClassification
		}
		garment, hasFeatured = wear, true
		// Resolve the immutable item bindings in exactly the same way as
		// runStep. Product photos and shared guides must match. The supporting
		// actor, for example, can legitimately be off camera after take 1.
		for _, node := range []*Node{plan, videos[i]} {
			args, refs, _, err := buildArgs(node, inputs, done, patches[node.Ref])
			if err != nil {
				return nil, err
			}
			urls, look, role := viralProductURLs(args, refs)
			if len(urls) == 0 || product != nil && !slices.Equal(product, urls) {
				return nil, agent.ErrVideoSourceOrder
			}
			changed := product != nil && (sharedRole != role || sharedLook != look)
			if role == "continuity" || sharedRole == "continuity" {
				if changed || look == "" || result["continuity_matches_product"] != true || slices.Contains(urls, look) {
					return nil, agent.ErrVideoContinuity
				}
			} else if changed || look != "" && (!wear || result["look_matches_product"] != true || slices.Contains(urls, look)) {
				return nil, agent.ErrVideoLook
			}
			product, sharedLook, sharedRole = urls, look, role
			if garment && node == videos[i] {
				// An edited pick or template must not replace the planner's
				// leading clothing instruction with script or still text.
				planned, _ := result["video_prompt"].(string)
				prompt, _ := args["prompt"].(string)
				if strings.TrimSpace(planned) == "" || !strings.HasPrefix(prompt, planned) {
					return nil, errors.New("服装复刻需要使用视频拆解的完整视频提示词，请检查连线")
				}
			}
		}
	}
	return ready, nil
}

func viralProductURLs(args map[string]any, refs []agent.Reference) ([]string, string, string) {
	raw, _ := args["reference_roles"].(string)
	roles := strings.Split(raw, ",")
	ids, _ := args["reference_images"].([]string)
	if id, ok := args["reference_images"].(string); ok {
		ids = []string{id}
	}
	if len(roles) != len(ids) {
		return nil, "", ""
	}
	var urls []string
	for i, role := range roles {
		role = strings.TrimSpace(role)
		if role != "product" && role != "look" && role != "continuity" {
			break
		}
		j := slices.IndexFunc(refs, func(r agent.Reference) bool { return r.ID == ids[i] })
		if j < 0 || refs[j].Kind != "image" || refs[j].URL == "" {
			return nil, "", ""
		}
		if role == "look" || role == "continuity" {
			return urls, refs[j].URL, role
		}
		urls = append(urls, refs[j].URL)
	}
	return urls, "", ""
}
