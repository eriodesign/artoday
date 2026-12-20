package agent

import (
	"fmt"
	"slices"
	"strings"

	"creator-backend/internal/rustai"
)

// The gateway validates fixed sizes against the positive rates on this exact
// line. A flat request price does not tell us which resolutions are supported.
func imageTiers(m rustai.ModelInfo) []string {
	var tiers []string
	for _, size := range []string{"1k", "2k", "4k", "8k"} {
		if m.Pricing.PerImage[size] > 0 {
			tiers = append(tiers, strings.ToUpper(size))
		}
	}
	return tiers
}

func imageLine(models []rustai.ModelInfo, model string) rustai.ModelInfo {
	var alias rustai.ModelInfo
	for _, m := range models {
		if m.Modality != "image" || m.MediaTool != "" || m.Deprecated {
			continue
		}
		if m.Code == model && model != "" {
			return m
		}
		if (isConcreteModel(model) && m.ID == model) || (!isConcreteModel(model) && m.IsDefault) {
			alias = m
		}
	}
	return alias
}

func unsupportedSize(tiers []string, size string) error {
	return fmt.Errorf("当前模型不支持 %s，请选择 %s 或切换模型", size, strings.Join(tiers, "、"))
}

func HasImageModel(args map[string]any) bool {
	return isConcreteModel(strArg(args, "model"))
}

// For automatic app selection, preserve the requested size. Only use authorized
// defaults and preferred edit lines, and pin the change before estimating cost.
func FitImageNode(models []rustai.ModelInfo, tool string, args map[string]any, automatic bool, refs int) error {
	if (tool != "edit_image" && tool != "generate_image") || UsesMediaRoute(tool, args) {
		return nil
	}
	size := strings.ToUpper(strings.TrimSpace(resolutionArg(args)))
	if size == "" {
		return nil
	}
	model := strArg(args, "model")
	line := imageLine(models, model)
	if rustai.AutomaticImageSize(model) || rustai.AutomaticImageSize(line.Code) {
		args["resolution"] = "auto"
		return nil
	}
	tiers := imageTiers(line)
	if len(tiers) == 0 || slices.Contains(tiers, size) {
		return nil
	}
	if automatic {
		candidates := []string{"image/default"}
		if tool == "edit_image" {
			candidates = append(liveEditLines(models), candidates...)
		}
		for _, code := range candidates {
			m := imageLine(models, code)
			if m.Code == "" || m.PriceSource == "public" || lineDown(m.Code) || (m.MaxRefs > 0 && refs > m.MaxRefs) {
				continue
			}
			if slices.Contains(imageTiers(m), size) {
				args["model"] = m.Code
				return nil
			}
		}
	}
	return unsupportedSize(tiers, size)
}

// A node using the default size may adapt. A concrete selection is a contract.
func renderSize(models []rustai.ModelInfo, model, key, size string, explicit bool) (string, error) {
	line := imageLine(models, model)
	if rustai.AutomaticImageSize(model) || rustai.AutomaticImageSize(line.Code) {
		return "auto", nil
	}
	tiers := imageTiers(line)
	if len(tiers) == 0 {
		return clampImageResolution(size, key), nil
	}
	if slices.Contains(tiers, size) {
		return size, nil
	}
	if explicit {
		return "", unsupportedSize(tiers, size)
	}
	if slices.Contains(tiers, "2K") {
		return "2K", nil
	}
	return tiers[0], nil
}
