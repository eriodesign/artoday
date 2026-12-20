package flowrun

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"slices"
)

// Compiled graphs use argument names instead of the canvas handle ID.
// frontend/tests/nodePorts.test.mjs verifies this contract against every node.
//
//go:embed ports.json
var portDocument []byte

type portSchema struct {
	Output string              `json:"output"`
	Inputs map[string][]string `json:"inputs"`
}

var portTypes map[string]portSchema

func init() {
	if err := json.Unmarshal(portDocument, &portTypes); err != nil {
		panic(err)
	}
}

func (g *Graph) checkPort(n Node, in Input) error {
	spec, known := portTypes[n.Tool]
	if !known {
		return nil
	} // Custom executors can supply a separate allow-list.
	arg := in.Arg
	// Saved graphs from the document builder use texts as an alias of prompt_in.
	if arg == "texts" && n.Tool == "compose_document" {
		arg = "prompt_in"
	}
	accepted, ok := spec.Inputs[arg]
	if !ok {
		return fmt.Errorf("节点 %s 没有输入端口 %s", n.Ref, in.Arg)
	}
	kind, key := parseFrom(in.From)
	var output string
	if kind == "slot" {
		output = g.slot(key).Kind
	} else {
		upstream := g.node(key).Tool
		output = portTypes[upstream].Output
		// These multi-output steps also expose identity copy, plans and outlines.
		if textArgs[arg] && (upstream == "talent_pack" || upstream == "compose_document" || upstream == "detail_page" || upstream == "storyboard") {
			output = "text"
		}
	}
	if output != "" && !slices.Contains(accepted, output) {
		return fmt.Errorf("节点 %s 的 %s 端口不能接收 %s", n.Ref, in.Arg, output)
	}
	if in.Pick != "" {
		switch in.Pick {
		case "text", "video_prompt", "first_frame_prompt", "script":
			if !slices.Contains(accepted, "text") {
				return fmt.Errorf("节点 %s 的 %s 端口与所选输出类型不符", n.Ref, in.Arg)
			}
		case "images":
			if !slices.Contains(accepted, "image") {
				return fmt.Errorf("节点 %s 的 %s 端口与所选输出类型不符", n.Ref, in.Arg)
			}
		default:
			return fmt.Errorf("节点 %s 的 %s 端口与所选输出类型不符", n.Ref, in.Arg)
		}
	}
	return nil
}
