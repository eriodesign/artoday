package flowrun

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

type marketFields map[string]any

func (f marketFields) text(key string) string {
	value, _ := f[key].(string)
	return strings.TrimSpace(value)
}

type marketTextField struct {
	Name              string
	Required          bool
	DifferentFrom     string
	Hex               bool
	PrintedPrefix     string
	VerifyInstruction bool
}

var marketColor = regexp.MustCompile("^#[0-9a-fA-F]{6}$")

// Compare decoded text so punctuation, escaping and case survive the trip from the form.
func matchesPrintedCopy(instruction, prefix, expected string) bool {
	for _, line := range strings.Split(instruction, "\n") {
		if raw, ok := strings.CutPrefix(line, prefix); ok {
			var text string
			return json.Unmarshal([]byte(raw), &text) == nil && text == expected
		}
	}
	return false
}

func (rule marketTextField) validate(f marketFields) error {
	if v, exists := f[rule.Name]; exists {
		text, ok := v.(string)
		if !ok || utf8.RuneCountInString(text) > 500 {
			return errors.New("补充文字不能超过 500 字")
		}
	}
	value := f.text(rule.Name)
	if rule.Hex && (rule.Required || value != "") && !marketColor.MatchString(value) {
		return errors.New("目标颜色应为六位 HEX 色值，如 #E9692C")
	}
	if rule.Required && value == "" {
		return errors.New("请填写必填文字")
	}
	if rule.DifferentFrom != "" && value == f.text(rule.DifferentFrom) {
		return errors.New("请填写不同的原文和新文字")
	}
	return nil
}

// Validate literal copy after decoding. A substring match would accept a
// different replacement whose text just happens to contain the intended one.
func (rule marketTextField) checkInstruction(f, fields marketFields, instruction string) error {
	value := f.text(rule.Name)
	same := fields[rule.Name] == f[rule.Name]
	switch {
	case rule.PrintedPrefix != "":
		if !same || (value != "" && !matchesPrintedCopy(instruction, rule.PrintedPrefix, value)) {
			return errors.New("请核对实际印刷文字与表单")
		}
	case rule.Hex:
		if !same || !strings.Contains(instruction, value) {
			return errors.New("改色指令与目标颜色不一致")
		}
	case rule.VerifyInstruction:
		if !same || !strings.Contains(instruction, value) {
			return errors.New("请核对模型与编辑区域")
		}
	}
	return nil
}

func (spec marketSpec) validateEdit(req *CreateRequest, id string, f marketFields, count, primaryCount int) error {
	field := f.text
	if req.Meta["stage"] != "image" || primaryCount != count || len(req.Graph.Nodes) != count {
		return errors.New("逐图处理需要每张原图对应一个编辑节点")
	}
	for _, rule := range spec.TextFields {
		if err := rule.validate(f); err != nil {
			return err
		}
	}
	for i, node := range req.Graph.Nodes {
		slot := fmt.Sprintf("primary_%d", i+1)
		if node.Ref != fmt.Sprintf("screen%d", i+1) || len(req.Bindings[slot]) != 1 || len(node.Inputs) != 1 ||
			node.Inputs[0].Arg != "image" || node.Inputs[0].Multi || node.Inputs[0].From != "slot:"+slot {
			return errors.New("编辑节点与原图顺序不符")
		}
		args := node.Args
		// A literal reference in args could bypass the one-image wiring.
		for _, key := range []string{"image", "image_url", "reference_images", "reference_image", "reference"} {
			if _, exists := args[key]; exists {
				return errors.New("逐图编辑只允许使用当前节点连接的原图")
			}
		}
		instruction, _ := args["instruction"].(string)
		roles, _ := args["market_refs"].([]any)
		ratio := args["aspect_ratio"]
		if ratio == nil {
			ratio = "auto"
		} // Older per-image graphs omitted the automatic setting.
		if ratio != field("aspectRatio") {
			return errors.New("节点与表单的画幅比例不一致")
		}
		if node.Tool != "edit_image" || args["market_app"] != id || args["mode"] != spec.EditMode || args["raw"] != false ||
			args["resolution"] != field("resolution") || args["count"] != float64(1) ||
			len(roles) != 1 || roles[0] != "primary" || strings.TrimSpace(instruction) == "" {
			return errors.New("图片处理模式、分辨率或指令有误")
		}
		fields, _ := args["market_fields"].(map[string]any)
		for key := range spec.Enums {
			if fields[key] != field(key) {
				return fmt.Errorf("编辑节点与表单的 %s 选项不一致", key)
			}
		}
		if spec.VerifyModel && args["model"] != field("modelId") {
			return errors.New("请核对模型与编辑区域")
		}
		for _, rule := range spec.TextFields {
			if err := rule.checkInstruction(f, fields, instruction); err != nil {
				return err
			}
		}
		subject, _ := args["subject"].(string)
		if spec.EditMode == "remove_bg" && subject != field("subject") {
			return errors.New("请核对抠图主体")
		}
	}
	return nil
}
