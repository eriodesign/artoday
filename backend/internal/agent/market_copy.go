package agent

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"
)

var (
	// Some planners put the layer name on a line of its own (with or
	// without Markdown). Match structural headings only, not product copy.
	layerHeading = regexp.MustCompile(`(?m)^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?(文案层|字体层|场景层|内容层)[ \t]*(?:[：:]\*\*|\*\*[：:]?|[：:]|\r?$)[ \t]*`)
	copyLayer    = regexp.MustCompile(`文案层\s*[：:]`)
	visualLayer  = regexp.MustCompile(`(?:字体|场景|内容)层\s*[：:]`)
	overlayLine  = regexp.MustCompile(`(?im)^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?VISIBLE_TEXT_OVERLAY[ \t]*(?:[：:]\*\*|\*\*[：:]?|[：:])?[ \t]*`)
	emptyField   = regexp.MustCompile(`(?i)(?:主标题|副标题|标签|补充文案)[ \t]*[：:][ \t]*(?:本屏无文字|无文字|无|no text)[ \t]*(?:[；;。！!.\r\n]|$)`)
	quotedField  = regexp.MustCompile(`(主标题|副标题|标签|补充文案)[ \t：:]*(“[^”]+”(?:[ 、，,]*“[^”]+”)*)`)
	quotedValue  = regexp.MustCompile(`“[^”]+”`)
)

// The plan and user-confirmed copy can each contain a full set of titles.
// Keep layout and styling but give the renderer just one authoritative list.
func screenLayers(prompt string) (visual, copy string) {
	visual, final, edited := strings.Cut(prompt, confirmedCopy)
	visual = oldRoles.ReplaceAllString(visual, "")
	visual, constraints, _ := strings.Cut(visual, renderRequirements)
	if loc := screenHeading.FindStringIndex(visual); loc != nil && loc[0] == 0 {
		visual = visual[:loc[1]] + "\n" + strings.TrimLeft(visual[loc[1]:], " \r\t\n")
	}
	visual = layerHeading.ReplaceAllString(visual, "${1}：")
	if overlay := overlayLine.FindStringIndex(visual); overlay != nil {
		rest := visual[overlay[1]:]
		end := len(rest)
		if next := visualLayer.FindStringIndex(rest); next != nil {
			end = next[0]
		}
		if next := copyLayer.FindStringIndex(rest); next != nil {
			end = min(end, next[0])
		}
		copy = strings.TrimSpace(rest[:end])
		visual = visual[:overlay[0]] + rest[end:]
	}
	if start := copyLayer.FindStringIndex(visual); start != nil {
		rest := visual[start[1]:]
		end := len(rest)
		if next := visualLayer.FindStringIndex(rest); next != nil {
			end = next[0]
		}
		if text := strings.TrimSpace(rest[:end]); text != "" {
			copy = text
		}
		visual = visual[:start[0]] + rest[end:]
	}
	if edited {
		copy, _, _ = strings.Cut(final, "\n完整文案清单：")
	}
	return strings.TrimSpace(visual + "\n" + constraints), strings.TrimSpace(copy)
}

// Older plans put multiple labels such as front and side in one field.
// Only expand fully recognized copy. Free text, bilingual lines and custom
// fields must never be lost to a partial regexp match.
func separateScreenLabels(copy string) string {
	if strings.Trim(quotedField.ReplaceAllString(copy, ""), " \t\r\n。，,；;") != "" {
		return copy
	}
	var lines []string
	for _, field := range quotedField.FindAllStringSubmatch(copy, -1) {
		for _, value := range quotedValue.FindAllString(field[2], -1) {
			lines = append(lines, field[1]+"："+value)
		}
	}
	return strings.Join(lines, "\n")
}

func renderMarketScreen(binding, prompt, override string) (string, error) {
	return renderMarketScreenFor("", binding, prompt, override)
}

func renderMarketScreenFor(app, binding, prompt, override string) (string, error) {
	visual, copy := screenLayers(prompt)
	if override != "" {
		copy = override
	} else if !strings.Contains(prompt, confirmedCopy) {
		if emptyField.MatchString(copy) {
			copy = strings.Trim(emptyField.ReplaceAllString(copy, ""), " \t\r\n；;。")
			if copy == "" {
				copy = "本屏无文字"
			}
		}
		copy = separateScreenLabels(copy)
	}
	if copy == "" {
		return "", fmt.Errorf("本屏缺少文案，请补全策划或明确填写「本屏无文字」")
	}
	plain := strings.TrimRight(copy, "。！!.,， ")
	if strings.EqualFold(plain, "no text") || plain == "本屏无文字" || plain == "无文字" || plain == "无" {
		copy = "本屏无文字，不添加任何标题、标签或说明文字，不继承首图上的排版文字。保留商品原生标识。"
	} else {
		layout := "标签依次紧邻内容层对应的分区。空间不足时缩小字号，"
		if app == "product_detail" {
			// The last instruction the renderer sees must agree with the approved art direction.
			layout = "保留本屏指定的字形与主次关系。以手机单屏可读为准，正文和图注都要清楚。空间不足就重新断行、调整主体占幅与文字落点，避免把文字挤成边角小字或另加色块。"
		}
		copy = "【本屏唯一可见文案】\n" + copy + "\n按原语言、大小写和标点逐字排版，每条仅出现一次，保留全部标签和补充文案。" + layout + "不得改写、遗漏、截断或新增。字段名、标注用的外引号、屏名、说明和参考图上的排版文字均不得印出。保留商品原生标识。"
	}
	return binding + "\n" + visual + "\n" + copy, nil
}

// Compare only visible copy, not focal lengths or colour values in the scene description.
var factToken = regexp.MustCompile(`(?i)(?:[0-9]+(?:[.][0-9]+)?[ ]*(?:%|％|厘米|毫米|毫升|公斤|千克|英寸|″|[-‑]?inch(?:es)?\b|元|折|天|年|小时|kg\b|ml\b|mm\b|cm\b)|ISO[ -]*[0-9]+|3C认证|有机认证|国家专利|纯棉|真皮|真丝)`)

// Accept translated unit labels without authorizing a new number or converting
// between units. The copy may use a different language from the supplied facts.
var factSpelling = strings.NewReplacer(
	" ", "", "％", "%", "毫米", "mm", "厘米", "cm", "公斤", "kg", "千克", "kg", "毫升", "ml",
	"英寸", "inch", "″", "inch", "inches", "inch", "-inch", "inch", "‑inch", "inch",
)

func validateCopyFacts(plan, facts string, count int) error {
	normalize := func(s string) string { return factSpelling.Replace(strings.ToLower(s)) }
	allowed := map[string]bool{}
	for _, token := range factToken.FindAllString(facts, -1) {
		allowed[normalize(token)] = true
	}
	for i := 1; i <= count; i++ {
		_, copy := screenLayers(MarketPrompt(plan+"【本次生成要求】", i))
		for _, token := range factToken.FindAllString(copy, -1) {
			if !allowed[normalize(token)] {
				return fmt.Errorf("第 %d 屏文案中的「%s」缺少商品依据，请补充资料或开启生成前确认文案", i, token)
			}
		}
	}
	return nil
}

// The reviewer handles semantic similarity. This final guard catches a copied
// visual description even when the headline, screen name or typography changes.
func validateDetailVisuals(plan string, count int, shots any, auto bool) error {
	manual, _ := shots.([]any)
	seen := map[[2]string]int{}
	for i := 1; i <= count; i++ {
		visual, _ := screenLayers(MarketPrompt(plan+renderRequirements, i))
		locs := layerHeading.FindAllStringSubmatchIndex(visual, -1)
		layers := map[string]string{}
		for j, loc := range locs {
			end := len(visual)
			if j+1 < len(locs) {
				end = locs[j+1][0]
			}
			text := strings.Map(func(r rune) rune {
				if unicode.IsSpace(r) || unicode.IsPunct(r) {
					return -1
				}
				return unicode.ToLower(r)
			}, visual[loc[1]:end])
			layers[visual[loc[2]:loc[3]]] += text
		}
		key := [2]string{layers["场景层"], layers["内容层"]}
		if key[0] == "" || key[1] == "" {
			return fmt.Errorf("第 %d 屏缺少场景或画面内容，请重新策划", i)
		}
		// Review mode lets people inspect and opt into the same framing.
		// Repeated user-selected shot types can intentionally share a layout.
		if first := seen[key]; auto && first > 0 {
			if len(manual) == count {
				a, _ := manual[first-1].(string)
				if a != "" && a == manual[i-1] {
					continue
				}
			}
			return fmt.Errorf("第 %d 屏与第 %d 屏的构图重复，请重新策划或开启生成前确认文案", i, first)
		}
		seen[key] = i
	}
	return nil
}
