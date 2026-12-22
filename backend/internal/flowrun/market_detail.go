package flowrun

import (
	"fmt"
	"strings"
)

// Preserve slot numbers when a type specimen sits between other references.
// The three planning passes see the specimen, only their text reaches renders.
func detailSources(f map[string]any, sizes map[string]int) (planning, rendering marketSources) {
	for i := 1; i <= sizes["primary"]; i++ {
		planning.add("primary", fmt.Sprintf("slot:primary_%d", i))
	}
	rendering = append(rendering, planning...)
	roles, _ := f["referenceRoles"].([]any)
	for i := 1; i <= sizes["reference"]; i++ {
		role := marketReferenceRole(f, i)
		if i <= len(roles) {
			if purpose, _ := roles[i-1].(string); purpose == "wordmark" || purpose == "typography" {
				role = purpose
			}
		}
		slot := fmt.Sprintf("slot:reference_%d", i)
		planning.add(role, slot)
		if role != "typography" {
			rendering.add(role, slot)
		}
	}
	return planning, rendering
}

// Proofs and approved runs skip the planning nodes. Keep the same separation
// even if the input was reconnected or its declared role was changed.
func validDetailProofSources(nodes []Node, f map[string]any, sizes map[string]int, phase string) bool {
	planned, rendered := detailSources(f, sizes)
	hasArtwork := false
	for _, s := range planned {
		if s.role == "wordmark" || s.role == "typography" {
			hasArtwork = true
			break
		}
	}
	if !hasArtwork {
		return true
	}
	if phase == "rest" {
		rendered.add("anchor", "slot:anchor_1")
	}
	for _, n := range nodes {
		if n.Tool != "generate_image" {
			continue
		}
		expected := rendered
		if n.Args["market_shot"] == "product_only" {
			expected = rendered[:sizes["primary"]]
		}
		if !expected.matches(&n, false) {
			return false
		}
	}
	return true
}

// Validate dependencies before any paid analysis. The graph, quote and canvas
// must all describe the same serial passes over the same ordered source images.
func validDetailChain(req *CreateRequest, spec marketSpec, f map[string]any, sizes map[string]int, stage string, count int) bool {
	nodes := req.Graph.Nodes
	if sizes["primary"] == 0 || len(nodes) < 3 || (stage != "review" && stage != "image") {
		return false
	}
	for _, node := range nodes {
		if node.Retry != nil || node.Gate != nil {
			return false
		}
	}
	sources, rendered := detailSources(f, sizes)
	refs := [...]string{"research", "direction", "plan"}
	stages := [...]string{"detail_research", "detail_direction", stage}
	for i, ref := range refs {
		n := &nodes[i]
		question, _ := n.Args["question"].(string)
		if (n.Args["detail_review"] == true && i != 2) || n.Ref != ref || n.Tool != "analyze_image" || n.TextKey != "question" || n.Args["market_app"] != "product_detail" ||
			n.Args["market_stage"] != stages[i] || n.Args["screen_count"] != float64(count) || strings.TrimSpace(question) == "" {
			return false
		}
		inputs := n.Inputs
		if i > 0 {
			if len(inputs) == 0 || !strings.Contains(question, "{1}") {
				return false
			}
			text := inputs[len(inputs)-1]
			if text.Arg != "prompt_in" || text.From != "node:"+refs[i-1] || text.Pick != "text" || text.Multi {
				return false
			}
			inputs = inputs[:len(inputs)-1]
		}
		roles, _ := n.Args["market_refs"].([]any)
		if len(roles) != len(sources) || len(inputs) != len(sources) {
			return false
		}
		for k, src := range sources {
			arg := "reference_images"
			if k == 0 {
				arg = "image"
			}
			if roles[k] != src.role || inputs[k].From != src.from || inputs[k].Arg != arg || inputs[k].Multi != (k != 0) || inputs[k].Pick == "text" {
				return false
			}
		}
	}
	// Only the requested shots can exempt matching compositions from deduplication.
	shots, _ := nodes[2].Args["detail_shots"].([]any)
	if nodes[2].Args["detail_review"] != true || len(shots) != count {
		return false
	}
	for i, shot := range shots {
		if shot != marketShotKind(f, spec, i) {
			return false
		}
	}
	if stage == "review" {
		return len(nodes) == 3 && req.Graph.Outputs["final"] == "node:plan"
	}
	if len(nodes) < 3+count || len(nodes) > 4+count {
		return false
	}
	finals := make([]string, 0, count+1)
	for i, n := range nodes[3 : 3+count] {
		if n.Tool != "generate_image" || n.Ref != fmt.Sprintf("screen%d", i+1) || n.Args["market_app"] != "product_detail" ||
			n.Args["market_screen"] != float64(i+1) || n.TextKey != "prompt" {
			return false
		}
		expected := rendered
		if n.Args["market_shot"] == "product_only" {
			expected = sources[:sizes["primary"]]
		}
		prompt, _ := n.Args["prompt"].(string)
		if !strings.HasPrefix(prompt, "{1}\n【本次生成要求】") || !expected.matches(&n, true) || n.Inputs[len(n.Inputs)-1].Pick != "text" || n.Inputs[len(n.Inputs)-1].Multi {
			return false
		}
		finals = append(finals, "node:"+n.Ref)
	}
	if len(nodes) == 4+count {
		n := nodes[3+count]
		if n.Tool != "stitch_images" || n.Ref != "long" || len(n.Inputs) != count {
			return false
		}
		for i, in := range n.Inputs {
			if in.From != finals[i] || in.Arg != "images" || !in.Multi {
				return false
			}
		}
		finals = append(finals, "node:long")
	}
	return req.Graph.Outputs["final"] == strings.Join(finals, ",")
}
