package agent

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
)

var oldRoles = regexp.MustCompile(`本张实际输入图片依次为：(服装图[^。]+)。风格参考仅用于版式与氛围，不改变商品。`)

// Both garment apps used these exact labels before explicit reference roles.
// A font preset is optional and never determines who should be in the photo.
func garmentRoles(args map[string]any, prompt string) []string {
	if app := strArg(args, "market_app"); (app != "" && !isGarment(app)) || intArg(args, "market_screen", 0) <= 0 {
		return nil
	}
	if roles := stringList(args["market_refs"]); len(roles) > 0 {
		return roles
	}
	match := oldRoles.FindStringSubmatch(prompt)
	if match == nil {
		return nil
	}
	var roles []string
	for _, label := range strings.Split(match[1], "、") {
		switch {
		case strings.HasPrefix(label, "服装图"):
			roles = append(roles, "primary")
		case strings.HasPrefix(label, "模特参考"):
			roles = append(roles, "model")
		case strings.HasPrefix(label, "风格参考"):
			roles = append(roles, "reference")
		default:
			return nil
		}
	}
	return roles
}

// The planner sees the same numbered inputs as the renderer. Each rendered
// shot also gets the binding independently of the text the planner returns.
func garmentBinding(roles []string, refCount int) (string, error) {
	return garmentBindingFor(roles, refCount, nil)
}

func garmentBindingFor(roles []string, refCount int, people []refPerson) (string, error) {
	if len(roles) != refCount {
		return "", fmt.Errorf("本屏需要 %d 张参考图，实际收到 %d 张。请检查连线、重复图片和模型参考图上限", len(roles), refCount)
	}
	if len(roles) == 0 || roles[0] != "primary" {
		return "", fmt.Errorf("缺少服装原图，请检查素材顺序")
	}
	var refs []string
	model := slices.Index(roles, "model")
	for i, role := range roles {
		var instruction string
		switch role {
		case "primary":
			instruction = "服装原图，只取衣物的颜色、材质、版型、五金、口袋和走线，忽略穿着者、内搭与背景"
		case "model":
			instruction = "指定模特，锁定脸型、五官、发型、肤色、年龄与身形，忽略此图的衣物和环境"
			if i != model {
				instruction = "仅辅助同一模特的其他视角，不引入第二个人"
			}
		case "pose", "scene", "lighting", "layout":
			instruction = referencePurpose[role] + "，不得复制人物身份、穿搭、商品或文字"
		case "reference":
			instruction = "仅参考版式与氛围，不采用人物、商品或文字"
		case "anchor":
			if i != len(roles)-1 {
				return "", fmt.Errorf("同组首图应放在原始素材之后")
			}
			instruction = "同组首图，保持穿搭、色调与服装细节一致，不复制文字、姿势或版式"
			if model < 0 {
				instruction += "，人物出镜时沿用此图的同一模特"
			} else {
				instruction += fmt.Sprintf("，人物以图%d的指定模特为准", model+1)
			}
		default:
			return "", fmt.Errorf("参考图 %d 用途不明确", i+1)
		}
		refs = append(refs, fmt.Sprintf("图%d：%s。", i+1, instruction))
	}
	if model >= 0 {
		refs = append(refs, fmt.Sprintf("人物出镜时，图%d是唯一人物来源。将服装适配到图%d人物的身形，任何角度和动作都不得继承服装图中穿着者的脸、头发、年龄、体型。", model+1, model+1))
	}
	return withTalentNotes(strings.Join(refs, "\n"), people), nil
}

func garmentPlan(question, variant string, roles []string, count int) (string, error) {
	return garmentPlanFor(question, variant, roles, count, nil)
}

func garmentPlanFor(question, variant string, roles []string, count int, people []refPerson) (string, error) {
	binding, err := garmentBindingFor(roles, count, people)
	if err != nil {
		return "", err
	}
	if slices.Contains(roles, "anchor") {
		return "", fmt.Errorf("策划只能使用原始素材")
	}
	var instruction string
	switch variant {
	case "model_reference":
		if !slices.Contains(roles, "model") {
			return "", fmt.Errorf("已选择上传模特，请重新连接指定模特图")
		}
		instruction = "上传模特试穿。先按下列图号区分衣物和人物。逐屏写明指定模特图号、该模特的可见特征及服装图号，禁止从服装图推断模特。每张按同一人和同一套穿搭独立描述，不可省略为“沿用上一屏”。"
	case "default":
		if slices.Contains(roles, "model") {
			return "", fmt.Errorf("AI 生成人物模式不接收模特图，请检查输入")
		}
		instruction = "AI 生成人物。先确定一位虚拟模特，逐屏完整重复同一组脸型、发型、年龄、身材特征和固定穿搭，只变换动作和镜头。"
	case "": // Garment detail can also contain product-only shots.
		instruction = "逐屏独立描述。服装特写只拍指定部位，人物出镜时遵守以下素材绑定。"
	default:
		return "", fmt.Errorf("无法识别服装策划模式")
	}
	return question + "\n【素材绑定】\n" + instruction + "\n" + binding, nil
}

func garmentPrompt(prompt string, roles []string, refCount int, override string) (string, error) {
	return garmentPromptFor(prompt, roles, refCount, override, nil)
}

func garmentPromptFor(prompt string, roles []string, refCount int, override string, people []refPerson) (string, error) {
	binding, err := garmentBindingFor(roles, refCount, people)
	if err != nil {
		return "", err
	}
	binding += "\n严格按内容层的分区、数量和位置构图。服装特写、平铺或面料细节区域仅展示指定部位，不添加模特肖像。"
	return renderMarketScreen(binding, prompt, override)
}
