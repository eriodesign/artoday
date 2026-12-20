package flowrun

import (
	"errors"
	"fmt"
)

// Keep the original validated app schema for editing. The executable snapshot
// contains only the selected row and the dependency closure of its final node.
// Both estimates and actual execution pass through this function.
func (r *CreateRequest) selectWorkOutput() error {
	if r.TargetOutputID == 0 {
		return nil
	}
	g := &r.Graph
	items, err := g.Items(r.Bindings)
	if err != nil {
		return err
	}
	row := r.TargetRow
	if len(items) == 1 {
		row = 0
	}
	if row < 0 || row >= len(items) {
		return errors.New("找不到原行，请检查素材数量")
	}
	if len(items) > 1 {
		r.Bindings = items[row]
		for i := range g.Slots {
			g.Slots[i].GroupSizes = nil
		}
		g.Fanout = nil
		if len(r.ItemOverrides) > 0 {
			if row < len(r.ItemOverrides) {
				r.ItemOverrides = r.ItemOverrides[row : row+1]
			} else {
				r.ItemOverrides = nil
			}
		}
		if batch, ok := r.Meta["batch"].(map[string]any); ok {
			if rows, ok := batch["rows"].([]any); ok && row < len(rows) {
				batch["rows"] = rows[row : row+1]
			}
		}
	}
	finals := outputRefs(g.Outputs["final"])
	if len(finals) > 1 {
		if r.TargetValue < 0 || r.TargetValue >= len(finals) {
			return errors.New("请保留原图的序号或只生成一张")
		}
		ref := finals[r.TargetValue]
		needed := map[string]bool{}
		var add func(string)
		add = func(ref string) {
			if needed[ref] {
				return
			}
			needed[ref] = true
			for _, dep := range g.node(ref).deps() {
				add(dep)
			}
		}
		add(ref)
		nodes := make([]Node, 0, len(needed))
		for _, node := range g.Nodes {
			if needed[node.Ref] {
				nodes = append(nodes, node)
				continue
			}
			for _, overrides := range r.ItemOverrides {
				delete(overrides, node.Ref)
			}
		}
		g.Nodes = nodes
		g.Outputs = map[string]string{"final": "node:" + ref}
	}
	for _, node := range g.Nodes {
		if (node.Tool == "generate_image" || node.Tool == "edit_image") && numArg(node.Args["count"]) > 1 {
			node.Args["count"] = 1.0
		}
	}
	if err := g.Validate(AllowedTool); err != nil {
		return fmt.Errorf("单项重做不可用：%w", err)
	}
	return nil
}
