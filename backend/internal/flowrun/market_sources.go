package flowrun

import (
	"fmt"
	"slices"
)

func marketReferenceRole(f map[string]any, i int) string {
	purposes, _ := f["referenceRoles"].([]any)
	if i > 0 && len(purposes) >= i {
		if role, _ := purposes[i-1].(string); slices.Contains([]string{"pose", "scene", "lighting", "layout"}, role) {
			return role
		}
	}
	return "reference"
}

type marketSource struct{ role, from string }
type marketSources []marketSource

func (s *marketSources) add(role, from string) {
	*s = append(*s, marketSource{role, from})
}

// Match the actual input order, not only the number of images. The plan
// occupies a separate text input and must never shift a reference number.
func (s marketSources) matches(node *Node, planned bool) bool {
	roles, _ := node.Args["market_refs"].([]any)
	inputs := node.Inputs
	if planned {
		if len(inputs) == 0 || inputs[len(inputs)-1].Arg != "prompt_in" || inputs[len(inputs)-1].From != "node:plan" {
			return false
		}
		inputs = inputs[:len(inputs)-1]
	}
	if len(roles) != len(s) || len(inputs) != len(s) {
		return false
	}
	for i, src := range s {
		in := inputs[i]
		if roles[i] != src.role || in.From != src.from || in.Arg != "reference_images" || !in.Multi {
			return false
		}
	}
	return true
}

// A layout owns the output ratio but never supplies the product identity.
// Validate app graphs at submission, before the first paid planning request.
func validLayoutShot(node *Node, id string, f map[string]any, sizes map[string]int, index int) bool {
	if node.Args["market_app"] != id || node.Ref != fmt.Sprintf("screen%d", index+1) {
		return false
	}
	var expected marketSources
	layout := ""
	if id == "sku" {
		if node.Args["market_screen"] != float64(index+1) || (f["skuBaseMode"] == "master") != (sizes["aux"] == 1) {
			return false
		}
		if sizes["aux"] == 1 && (index == 0 || f["skuKeepLayout"] == true) {
			layout = "aux"
			expected.add(layout, "slot:aux_1")
		} else if index > 0 && f["skuKeepLayout"] == true {
			layout = "anchor"
			expected.add(layout, "node:screen1")
		}
	}
	variant := fmt.Sprintf("variant%d", index-1)
	if id == "sku" && index > 0 && sizes[variant] > 0 {
		expected.add("variant", "slot:"+variant+"_1")
	} else {
		for i := 1; i <= sizes["primary"]; i++ {
			expected.add("primary", fmt.Sprintf("slot:primary_%d", i))
		}
	}
	if id == "product_poster" {
		layout = "reference"
		for i := 1; i <= sizes["reference"]; i++ {
			expected.add("reference", fmt.Sprintf("slot:reference_%d", i))
		}
	}
	actual, _ := node.Args["market_layout"].(string)
	return layout == actual && expected.matches(node, id == "sku")
}
