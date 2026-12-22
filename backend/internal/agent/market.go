package agent

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/image/font"
	"golang.org/x/image/font/basicfont"
	"golang.org/x/image/math/fixed"
)

const screenDigits = "([0-9]+|[一二三四五六七八九十]+)"

var screenHeading = regexp.MustCompile(`(?:#{1,6}[ \t]*|\*\*)?(?:【第\s*` + screenDigits + `\s*[屏张][^】]*】|主文案\s*` + screenDigits + `[ \t]*(?:[:：｜|—-]|\r?\n)|屏幕定位[：:\s]*[“"]?` + screenDigits + `\s*[-—])(?:\*\*)?`)
var chineseScreens = [...]string{"", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二", "十三", "十四"}

func screenNumber(label string) int {
	if value, err := strconv.Atoi(label); err == nil {
		return value
	}
	for i, name := range chineseScreens {
		if name == label {
			return i
		}
	}
	return 0
}

var sharedTitles = regexp.MustCompile(`(?m)^[ \t]*(?:主标题|副标题或卖点)[：:][^\n]*\n?`)

const confirmedCopy = "【用户最终确认文案｜最高优先级】"
const renderRequirements = "【本次生成要求】"

// Older graphs repeat the product title after every planned screen. Remove
// only those shared fields, never the screen's own (or edited) headline.
func withoutSharedTitles(s string) string {
	before, after, ok := strings.Cut(s, "【用户输入信息】")
	if !ok {
		return s
	}
	fields, final, confirmed := strings.Cut(after, confirmedCopy)
	s = before + "【用户输入信息】" + sharedTitles.ReplaceAllString(fields, "")
	if confirmed {
		s += confirmedCopy + final
	}
	return s
}

// MarketPrompt selects one screen. The planner is shared by all image nodes. Keep only the requested screen
// plus the user's common constraints, in both canvas and headless execution.
func MarketPrompt(prompt string, index int) string {
	if index < 1 {
		return prompt
	}
	plan, constraints, ok := strings.Cut(prompt, renderRequirements)
	if !ok {
		if strings.Contains(prompt, confirmedCopy) {
			return withoutSharedTitles(prompt)
		}
		return prompt
	}
	matches := screenHeading.FindAllStringSubmatchIndex(plan, -1)
	var selected string
	for i, match := range matches {
		for j := 2; j < len(match); j += 2 {
			if match[j] < 0 {
				continue
			}
			n := screenNumber(plan[match[j]:match[j+1]])
			if n != index {
				continue
			}
			end := len(plan)
			if i+1 < len(matches) {
				end = matches[i+1][0]
			}
			if selected != "" || strings.TrimSpace(plan[match[1]:end]) == "" {
				return ""
			}
			selected = strings.TrimSpace(plan[match[0]:end])
		}
	}
	if selected == "" {
		return ""
	}
	// White product shots still validate and depend on the shared plan. Discard
	// its scene, people and typography so they cannot override this shot.
	if strings.HasPrefix(strings.TrimSpace(constraints), "【白底主图】") {
		return strings.TrimSpace(constraints)
	}
	if strings.Contains(selected, "文案层") || overlayLine.MatchString(selected) || strings.Contains(constraints, confirmedCopy) {
		constraints = withoutSharedTitles(constraints)
	}
	// Keep the boundary until the last render. Otherwise the final multiline
	// copy field can absorb per-shot layout, typography or camera instructions.
	if strings.TrimSpace(constraints) == "" {
		return selected
	}
	return selected + "\n" + renderRequirements + "\n" + strings.TrimSpace(constraints)
}

func validateMarketPlan(plan string, count int) error {
	if count < 1 || count > 14 {
		return fmt.Errorf("逐屏策划数量无效")
	}
	if len(screenHeading.FindAllStringIndex(plan, -1)) != count {
		return fmt.Errorf("策划与要求的 %d 屏不一致，请重新策划，尚未开始生图", count)
	}
	for i := 1; i <= count; i++ {
		selected := MarketPrompt(plan+"【本次生成要求】", i)
		if selected == "" {
			return fmt.Errorf("策划缺少第 %d 屏或编号重复，尚未开始生图", i)
		}
		if _, copy := screenLayers(selected); copy == "" {
			return fmt.Errorf("第 %d 屏未标明文案或无文字，尚未开始生图", i)
		}
	}
	return nil
}

func mockMarketPlan(args map[string]any) string {
	title := firstNonEmpty(strArg(args, "product_title"), "商品")
	switch strArg(args, "market_stage") {
	case "detail_research":
		return "演示模式。仅测试商品与需求分析的流程，未识别商品。"
	case "detail_direction":
		return "演示模式。仅测试分镜流程，未生成实际设计。"
	case "analysis":
		return "产品名称：" + title + "\n视觉风格：自然光，简洁背景\n核心卖点：突出商品外观与细节\n节日主题：\n价格标签：\n促销活动：\n其他元素：柔和投影"
	case "selling_point":
		return "展示商品外观与细节"
	case "product_analysis":
		return "产品名称：" + title + "\n母版文案：" + title + "\n规格参数："
	case "master_analysis":
		return "保持母版的商品位置、文字层级与标识"
	case "variant_comparison":
		return "仅替换各规格的商品和名称"
	}
	var result strings.Builder
	for i := 1; i <= min(intArg(args, "screen_count", 1), 14); i++ {
		if args["detail_review"] == true {
			fmt.Fprintf(&result, "【第 %d 屏 · 演示】\n文案层：本屏无文字\n字体层：无\n场景层：演示背景\n内容层：流程测试样例 %d\n", i, i)
			continue
		}
		fmt.Fprintf(&result, "【第 %d 屏 · 商品展示】\n文案层：\n主标题：%s\n副标题：\n标签：\n补充文案：\n字体层：清晰易读\n场景层：自然光\n内容层：第 %d 张，主体居中，保留产品细节\nVISIBLE_TEXT_OVERLAY\n", i, title, i)
	}
	return result.String()
}

// Unlike the generic SVG demo, a planned screen must be decodable by stitch_images.
func (e *Engine) mockScreen(ctx context.Context, userID, projectID int64, aspect string, screen int) persistedImage {
	w, h := mockDims(aspect)
	im := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(im, im.Bounds(), image.NewUniform(color.RGBA{35, 95 + uint8(screen%14)*8, 110, 255}), image.Point{}, draw.Src)
	d := font.Drawer{Dst: im, Src: image.White, Face: basicfont.Face7x13}
	label := fmt.Sprintf("Artoday DEMO / %02d", screen)
	d.Dot = fixed.P((w-d.MeasureString(label).Round())/2, h/2)
	d.DrawString(label)
	var buf bytes.Buffer
	if err := png.Encode(&buf, im); err != nil {
		return persistedImage{}
	}
	sf, err := e.Storage.SaveBytes(buf.Bytes(), "png", "image/png", "screen.png", "generated")
	if err != nil {
		return persistedImage{}
	}
	e.insertAsset(ctx, userID, projectID, sf, 0)
	return persistedImage{Local: sf.URL, W: w, H: h}
}
