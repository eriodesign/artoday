// Package flowrun runs node flows server-side (apps, talent generation): the
// same nodes as the canvas, compiled by the frontend into a Graph, executed
// item by item so a run survives closing the page.
package flowrun

import (
	"errors"
	"fmt"
	"strings"

	"creator-backend/internal/pubid"
)

const (
	MaxNodes = 20
	MaxItems = 12
	MaxRetry = 3
	MaxGate  = 3
)

// Graph is a compiled flow. Ports are already resolved to tool args.
type Graph struct {
	PriceVersion int64    `json:"price_version,omitempty"` // Set only by Service.Create.
	Version      int      `json:"version"`
	Slots        []Slot   `json:"slots"`
	Fanout       []string `json:"fanout,omitempty"` // list slots zipped by index: one item per element
	Nodes        []Node   `json:"nodes"`
	// Use node:<ref> for final and qa. Concatenate comma-separated final references in order.
	Outputs map[string]string `json:"outputs,omitempty"`
}

// Slot is an external input of the flow (the photos, the talent…).
type Slot struct {
	Key        string `json:"key"`
	Kind       string `json:"kind"` // image | video | text
	List       bool   `json:"list,omitempty"`
	GroupSizes []int  `json:"group_sizes,omitempty"` // Per-row reference counts apply only to image lists expanded by row.
	Label      string `json:"label,omitempty"`
}

// Node is one step: a tool call (or prompt_template, run in-process).
type SkillSnapshot struct {
	Slug         string `json:"slug"`
	Version      int    `json:"version"`
	Instructions string `json:"instructions"`
}

type Node struct {
	Skill   *SkillSnapshot `json:"skill,omitempty"`
	Ref     string         `json:"ref"`
	Tool    string         `json:"tool"`
	Name    string         `json:"name,omitempty"`
	Args    map[string]any `json:"args"`
	TextKey string         `json:"text_key,omitempty"` // arg that text inputs are filled into ({1} {2}…)
	Inputs  []Input        `json:"inputs,omitempty"`
	Retry   *Retry         `json:"retry,omitempty"`
	Gate    *Gate          `json:"gate,omitempty"`
}

// Input wires a slot or an upstream node into a tool arg.
type Input struct {
	Arg   string `json:"arg"`
	Multi bool   `json:"multi,omitempty"`
	From  string `json:"from"`           // slot:<key> | node:<ref>
	Pick  string `json:"pick,omitempty"` // images | text | "" (first image, or text when the source only has text)
	Role  string `json:"role,omitempty"` // reference role for image inputs (character / product …)
}

// Retry: when this node fails, rerun from From (an ancestor or itself) at most Max times.
type Retry struct {
	From string `json:"from"`
	Max  int    `json:"max,omitempty"`
}

// Gate: a QA node whose result must pass (result.pass, or result[Field] >= Min);
// otherwise rerun from RerunFrom at most Max times, then flag the item for review.
type Gate struct {
	Min       float64 `json:"min,omitempty"`
	Field     string  `json:"field,omitempty"`
	RerunFrom string  `json:"rerun_from"`
	Max       int     `json:"max,omitempty"`
}

// Value flows between steps: an image / video (URL) or a text.
type Value struct {
	Kind      string   `json:"kind"` // image | video | text
	URL       string   `json:"url,omitempty"`
	RemoteURL string   `json:"remote_url,omitempty"`
	Poster    string   `json:"poster_url,omitempty"`
	Text      string   `json:"text,omitempty"`
	Width     int      `json:"width,omitempty"`
	Height    int      `json:"height,omitempty"`
	Label     string   `json:"label,omitempty"`
	Role      string   `json:"role,omitempty"`
	Group     string   `json:"group,omitempty"`
	View      string   `json:"view,omitempty"`
	TalentID  pubid.ID `json:"talent_id,omitempty"` // Read both public IDs and numeric IDs stored by older runs.
}

// textArgs are tool args that take text inputs rather than images.
var textArgs = map[string]bool{"prompt_in": true, "texts": true, "source_text": true}

func parseFrom(from string) (kind, key string) {
	k, v, ok := strings.Cut(from, ":")
	if !ok {
		return "", ""
	}
	return k, v
}

// outputRefs lists the node refs of an outputs entry ("node:a" or "node:a,node:b"), in order.
func outputRefs(v string) []string {
	var out []string
	for _, part := range strings.Split(v, ",") {
		if k, ref := parseFrom(strings.TrimSpace(part)); k == "node" && ref != "" {
			out = append(out, ref)
		}
	}
	return out
}

func (g *Graph) node(ref string) *Node {
	for i := range g.Nodes {
		if g.Nodes[i].Ref == ref {
			return &g.Nodes[i]
		}
	}
	return nil
}

func (g *Graph) slot(key string) *Slot {
	for i := range g.Slots {
		if g.Slots[i].Key == key {
			return &g.Slots[i]
		}
	}
	return nil
}

// deps returns the upstream node refs of a node.
func (n *Node) deps() []string {
	var out []string
	for _, in := range n.Inputs {
		if k, v := parseFrom(in.From); k == "node" && !contains(out, v) {
			out = append(out, v)
		}
	}
	return out
}

// descendants returns ref and every node downstream of it.
func (g *Graph) descendants(ref string) map[string]bool {
	out := map[string]bool{ref: true}
	for changed := true; changed; {
		changed = false
		for _, n := range g.Nodes {
			if out[n.Ref] {
				continue
			}
			for _, d := range n.deps() {
				if out[d] {
					out[n.Ref] = true
					changed = true
					break
				}
			}
		}
	}
	return out
}

// Validate checks structure, the tool allow-list and acyclicity.
func (g *Graph) Validate(allowed func(tool string) bool) error {
	if g.Version != 1 {
		return errors.New("流程格式版本不支持")
	}
	if len(g.Nodes) == 0 || len(g.Nodes) > MaxNodes {
		return fmt.Errorf("流程节点数需要在 1–%d 之间", MaxNodes)
	}
	seen := map[string]bool{}
	for _, n := range g.Nodes {
		if n.Ref == "" || seen[n.Ref] {
			return fmt.Errorf("节点标识重复或为空：%q", n.Ref)
		}
		seen[n.Ref] = true
		if n.Tool != "prompt_template" && (allowed == nil || !allowed(n.Tool)) {
			return fmt.Errorf("流程里不能使用这个节点：%s", n.Tool)
		}
	}
	for _, n := range g.Nodes {
		for _, in := range n.Inputs {
			if in.Arg == "" {
				return fmt.Errorf("节点 %s 有未指定参数的输入", n.Ref)
			}
			switch k, v := parseFrom(in.From); k {
			case "slot":
				if g.slot(v) == nil {
					return fmt.Errorf("节点 %s 连接了不存在的输入 %s", n.Ref, v)
				}
			case "node":
				if !seen[v] || v == n.Ref {
					return fmt.Errorf("节点 %s 连接了不存在的上游 %s", n.Ref, v)
				}
			default:
				return fmt.Errorf("节点 %s 的连接格式不对：%s", n.Ref, in.From)
			}
		}
		if n.Retry != nil {
			if n.Retry.Max < 0 || n.Retry.Max > MaxRetry {
				return fmt.Errorf("节点 %s 的重试次数不能超过 %d 次", n.Ref, MaxRetry)
			}
			if !g.isAncestorOrSelf(n.Retry.From, n.Ref) {
				return fmt.Errorf("节点 %s 的重试起点必须是它自己或它的上游", n.Ref)
			}
		}
		if n.Gate != nil {
			if n.Gate.Max < 0 || n.Gate.Max > MaxGate {
				return fmt.Errorf("节点 %s 的质检重跑次数不能超过 %d 次", n.Ref, MaxGate)
			}
			if !g.isAncestorOrSelf(n.Gate.RerunFrom, n.Ref) {
				return fmt.Errorf("节点 %s 的质检重跑起点必须是它的上游", n.Ref)
			}
		}
	}
	for key, v := range g.Outputs {
		for _, part := range strings.Split(v, ",") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			k, ref := parseFrom(part)
			if k != "node" || !seen[ref] {
				return fmt.Errorf("流程输出 %s 指向了不存在的节点：%s", key, part)
			}
			if key != "final" && strings.Contains(v, ",") {
				return fmt.Errorf("流程输出 %s 只能指向一个节点", key)
			}
		}
	}
	for _, f := range g.Fanout {
		if s := g.slot(f); s == nil || !s.List {
			return fmt.Errorf("批量输入 %s 必须是列表", f)
		}
	}
	// Detect graph cycles.
	state := map[string]int{}
	var visit func(ref string) bool
	visit = func(ref string) bool {
		switch state[ref] {
		case 1:
			return false
		case 2:
			return true
		}
		state[ref] = 1
		for _, d := range g.node(ref).deps() {
			if !visit(d) {
				return false
			}
		}
		state[ref] = 2
		return true
	}
	for _, n := range g.Nodes {
		if !visit(n.Ref) {
			return errors.New("流程里有循环连接")
		}
	}
	// Report cycles before port errors so the dependent chain can be repaired first.
	for _, n := range g.Nodes {
		for _, in := range n.Inputs {
			if err := g.checkPort(n, in); err != nil {
				return err
			}
		}
	}
	return nil
}

func (g *Graph) isAncestorOrSelf(anc, ref string) bool {
	return anc != "" && g.node(anc) != nil && g.descendants(anc)[ref]
}

// Items splits slot bindings into per-item inputs: fanout slots are zipped by
// index, other slots are shared by every item.
func (g *Graph) Items(bind map[string][]Value) ([]map[string][]Value, error) {
	n := 1
	groups := make(map[string][]int)
	for _, slot := range g.Slots {
		if slot.GroupSizes == nil {
			continue
		}
		if slot.Kind != "image" || !slot.List || !contains(g.Fanout, slot.Key) || len(slot.GroupSizes) == 0 || len(slot.GroupSizes) > MaxItems {
			return nil, fmt.Errorf("输入 %s 的分组设置无效", slot.Key)
		}
		offsets := []int{0}
		for i, size := range slot.GroupSizes {
			if size < 1 || size > 8 {
				return nil, fmt.Errorf("输入 %s 的第 %d 行需要 1–8 张图", slot.Key, i+1)
			}
			offsets = append(offsets, offsets[i]+size)
		}
		if offsets[len(offsets)-1] != len(bind[slot.Key]) {
			return nil, fmt.Errorf("输入 %s 的分组总数与图片数量不一致", slot.Key)
		}
		groups[slot.Key] = offsets
	}
	for i, f := range g.Fanout {
		count := len(bind[f])
		if offsets := groups[f]; offsets != nil {
			count = len(offsets) - 1
		}
		if i == 0 {
			n = count
		}
		if count != n {
			return nil, fmt.Errorf("批量输入数量不一致：%s 有 %d 行，需要 %d 行", f, count, n)
		}
	}
	if n == 0 || n > MaxItems {
		return nil, fmt.Errorf("批量输入需要 1–%d 行", MaxItems)
	}
	items := make([]map[string][]Value, n)
	for i := range items {
		m := map[string][]Value{}
		for _, s := range g.Slots {
			values := bind[s.Key]
			if offsets := groups[s.Key]; offsets != nil {
				m[s.Key] = values[offsets[i]:offsets[i+1]:offsets[i+1]]
			} else if contains(g.Fanout, s.Key) {
				m[s.Key] = []Value{values[i]}
			} else {
				m[s.Key] = values
			}
		}
		items[i] = m
	}
	return items, nil
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
