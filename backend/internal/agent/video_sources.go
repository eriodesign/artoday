package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"creator-backend/internal/rustai"
)

// MaxVideoSources bounds the full set even when a catalog omits max_refs.
const MaxVideoSources = 16

// One entry per connected image, in generation order. A contact sheet is
// analysis-only and never occupies a slot in this list.
type videoSources []string

var videoSourceLabels = map[string]string{
	"composition": "COMPOSITION only. Reproduce the exact room layout, background landmarks, lighting, lens angle, crop, subject scale, pose, gaze, hand placement and clothing of this source frame. Explicit setting, wardrobe, brief and product assignments take precedence. Never copy its face, hair, featured item, text or overlays",
	"continuity":  "CONTINUITY STILL. Match the lead, styling, product placement, recurring set and light across cuts. PRODUCT and PRESENTER photos override details. Do not copy pose, crop, gestures or add people",
	"look":        "WEARING REFERENCE only. Same lead and garment in all shots. Use the on-body fit, proportions and hairstyle. PRODUCT photos override garment details and PRESENTER photos override identity. Never copy this still's pose or background",
	"product":     "PRODUCT only. Preserve shape, color, material, markings and packaging. Treat multiple angles as views of one item. Ignore any wearer or mannequin. Never reproduce the grid or collage",
	"scene":       "SETTING only. Match the environment and spatial layout, excluding its people and merchandise",
	"outfit":      "WARDROBE only. Match cut, fabric, color and pattern, ignoring the wearer's face and body",
	"presenter":   "PRESENTER only. All views show one lead. Match this exact face, age, build and complexion on face, neck, arms and hands in every shot. Never copy or blend faces from the original video, product wearer or mannequin. Render clear facial features even when guide faces are blurred. Keep natural hair unless covered by the product. Ignore clothing and surroundings",
	"supporting":  "SUPPORTING ACTOR only. Keep this identity distinct from the lead. Appear on screen only in assigned shots (default: opening only). Continue speaking off camera as directed without reappearing or moving the lead's lips. Never wear the product",
}

// A product reference may itself show a person or several views. Keep this
// exception out of ordinary product prompts and in both wig render stages.
var wigProduct = regexp.MustCompile(`(?i)假[发髮]|(?:^|[^a-z])(?:wigs?|hairpieces?)(?:[^a-z]|$)`)

// Ignore system boilerplate ("including hairpieces") when detecting real wig runs.
func isWigPrompt(prompt string) bool {
	cleaned := strings.ReplaceAll(prompt, "including hairpieces", "")
	return wigProduct.MatchString(cleaned)
}

const wigRule = "For the wig, match the product's hairline, part, length, color, texture and density from all available angles. When worn, the wig replaces the presenter's hair, never their face."

// The source and the talent headshot often have very different hair. Never
// treat a talent's saved hairstyle as part of the product description.
const directorHairRule = "For a wig, use only PRODUCT and the explicit product brief for shade, texture, braid pattern, tip length, density, part and hairline. Keep the specified length even when moving. Ignore hair in presenter photos, identity notes and source footage. Preserve the presenter's face."

// Keep the garment decision separate from any dress mentioned by a speaker,
// visible on a presenter, or described in an optional styling reference.
const wearGarmentPrefix = "Wear the supplied garment "

// A garment describes the state at t=0, never an event to enact. Keep the
// original leading marker so the renderer still builds a motion guide.
const (
	legacyGarmentSwap = wearGarmentPrefix + "on the lead in every shot showing that body area. Replace all clothing there, including any conflicting sleeves, inner layers, ruffles or matching headwear from the reference clip. Extra styling must leave the product visible and unchanged."
	wearingState      = wearGarmentPrefix + "from the first frame through the last frame, including both sides of each cut. Keep its shape, trim and fit constant even after turns or occlusion."
	wearingContinuity = "The lead is already dressed throughout. Keep the same wearer, hair, head styling and exposed areas across shots. No dressing action, wardrobe transition, before-and-after reveal or morph. Reference photos describe appearance only. Never insert a still, catalog shot, mannequin, hanger, collage or studio backdrop from a photo."
)

func wearsVideoGarment(prompt string) bool {
	return strings.HasPrefix(withoutVisualSources(prompt), wearGarmentPrefix)
}

func videoAllowsWardrobe(direction string) bool {
	return !strings.Contains("\n"+direction, "\nPresenter: Show hands only") &&
		!strings.Contains("\n"+direction, "\nPresenter: Show the product alone")
}

// Older saved graphs passed the preservation rule as a director override.
// Change only our own boilerplate, never text in a shot or spoken line.
func normalizeVideoWardrobe(direction string) string {
	const (
		keep  = "Preserve the reference staging, setting and wardrobe unless explicitly overridden by the sources, shots or brief."
		adapt = "Adapt only the requested sources and dialogue."
	)
	lines := strings.Split(direction, "\n")
	for i, line := range lines {
		if strings.HasPrefix(line, "Shot ") {
			break
		}
		if strings.HasPrefix(line, "Match this real-time reference interval beat for beat:") ||
			strings.HasPrefix(line, "Match the reference shot sequence within the target duration:") ||
			line == keep || line == adapt {
			line = strings.Replace(line, keep, "Preserve the reference staging and setting unless overridden.", 1)
			lines[i] = strings.Replace(line, adapt, "Use the supplied product throughout.", 1)
		}
	}
	return strings.Join(lines, "\n")
}

// Put measured product details before the timed shots. Long generated prose
// is trimmed after both, and changing models rebuilds only the source header.
func garmentDirection(direction, details string) string {
	rule := legacyGarmentSwap
	if !videoAllowsWardrobe(direction) {
		rule = "Show the supplied garment as an unworn product. Respect the presenter restrictions."
	}
	if details != "" {
		rule += " Product details: " + details
	}
	return strings.TrimSpace(rule + "\n" + direction)
}

// The app used several variants of the timing header. These instructions
// also survive in saved analyses. Never rewrite an authored shot or dialogue.
func wearingDirection(direction string) string {
	if rest, ok := strings.CutPrefix(direction, legacyGarmentSwap); ok {
		direction = wearingState + rest
	}
	lines := strings.Split(direction, "\n")
	for i, line := range lines {
		if strings.HasPrefix(line, "Shot ") {
			break
		}
		if strings.HasPrefix(line, "Match this real-time reference interval beat for beat:") ||
			strings.HasPrefix(line, "Match the reference shot sequence within the target duration:") {
			line = strings.Replace(line, " Replace the product with the supplied product.", " Use the supplied product throughout.", 1)
			line = strings.Replace(line, " Replace the source product with the supplied product.", " Use the supplied product throughout.", 1)
			lines[i] = strings.Replace(line, " It replaces any clothing covering the same area.", "", 1)
			break
		}
	}
	return strings.Join(lines, "\n")
}

// Reject explicit conflicting actions in the English motion plan. Avoid
// ordinary cues like a camera move or the lead passing a clothes rack.
var conflictingLookAction = regexp.MustCompile(`(?i)(?:` +
	`\b(?:she|he|model|lead|presenter|wearer|woman|man)\s+(?:(?:then|quickly|instantly|suddenly)\s+)?(?:changes?\s+(?:into|out of)|puts? on|takes? off|removes?)\s+(?:[a-z-]+\s+){0,5}(?:outfit|dress|garment|skirt|jacket|shirt|costume|clothes)` +
	`|\b(?:dress|outfit|garment|wardrobe)\s+(?:morphs|transforms|changes|switches)\s+(?:into|to|from)` +
	`|\b(?:removing|replacing) (?:the )?(?:original|source|reference)(?:[ -][a-z-]+){0,4} (?:clothing|sleeves?|outfit|dress|garment|skirt|jacket|shirt|costume|clothes)` +
	`|(?:^|[.!,;:\]\n])\s*(?:then )?(?:cut(?:s)? to|open(?:s)? (?:on|with)|insert)\s+(?:an? |the )?(?:standalone |isolated |static )?(?:mannequin|hanger shot|product (?:photo|still|packshot)|catalog (?:shot|image))` +
	`)\b`)

// A narrator can talk about a costume change without showing one. Omit
// known dialogue from this check only, never modify the spoken words.
func conflictsWithWearing(plan, direction, script string) bool {
	if !conflictingLookAction.MatchString(plan) {
		return false
	}
	lines := directedLines(direction)
	for _, line := range strings.Split(script, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}
	return conflictingLookAction.MatchString(omitEchoes(plan, lines))
}

// Keep a leading garment-wear directive on line 1 so prepending timing guides
// never breaks wearsVideoGarment or lets bindCast disagree with motionGuide.
func prependPreservingGarment(prefix, prompt string) string {
	if prefix == "" {
		return prompt
	}
	if strings.HasPrefix(prompt, wearGarmentPrefix) {
		first, rest, ok := strings.Cut(prompt, "\n")
		if !ok {
			return first + "\n" + prefix
		}
		return first + "\n" + prefix + "\n" + rest
	}
	return prefix + "\n" + prompt
}

// Trim long structured descriptions cleanly without slicing the final word.
func trimWordBoundary(s string, max int) string {
	s = strings.TrimSpace(s)
	if max <= 0 || utf8.RuneCountInString(s) <= max {
		return s
	}
	r := []rune(s)
	cut := max - 1
	for i := cut; i > max*2/3; i-- {
		if r[i] == ' ' || r[i] == ',' || r[i] == ';' {
			cut = i
			break
		}
	}
	return strings.TrimRight(string(r[:cut]), " ,;:") + "…"
}

var (
	nonverbalVideoCue = regexp.MustCompile(`(?i)\b(?:nonverbal|no spoken dialogue|no dialogue|no speech or vocals)\b`)
	autoShotMeasure   = regexp.MustCompile(`(?:^|\s)(?:Quiet mix (?:\d+(?:\.\d+)?-\d+(?:\.\d+)?s(?:,\s*)?)+\.|Motion peaks (?:\d+(?:\.\d+)?s(?:,\s*)?)+\.|Mix peaks (?:\d+(?:\.\d+)?s(?:,\s*)?)+\.|Mix pitch over thirds \d+/\d+/\d+ Hz\.)`)
	shotHeaderRe      = regexp.MustCompile(`^Shot \d+ \[([^\]]+)\]:?(.*)$`)
)

const plannerShotMetaLine = "Shot overrides win. Time lists use this clip’s clock. Times inside quoted action or tone notes start at the original shot. Never speak directions or measurements. Use mix and motion peaks only as cues. Verify speech, stresses and gestures against the reference."

func isNonverbalVideoPrompt(prompt string) bool {
	if strings.Contains(prompt, "Spoken words (verbatim):") {
		return false
	}
	return strings.Contains(prompt, "Nonverbal visual performance; no spoken dialogue") || nonverbalVideoCue.MatchString(prompt)
}

// Strip auto-measured audio/motion telemetry outside quoted user text before
// sending the direction to image/video diffusion models. The vision planner
// still receives the full raw direction with all measured peaks and pitch Hz.
func stripAutoTelemetryOutsideQuotes(body string) string {
	var out strings.Builder
	var plain strings.Builder
	flush := func() {
		if plain.Len() == 0 {
			return
		}
		cleaned := autoShotMeasure.ReplaceAllString(plain.String(), " ")
		cleaned = strings.Join(strings.Fields(cleaned), " ")
		if cleaned != "" {
			if out.Len() > 0 && !strings.HasPrefix(cleaned, ".") && !strings.HasPrefix(cleaned, ",") && !strings.HasPrefix(cleaned, ";") {
				out.WriteByte(' ')
			}
			out.WriteString(cleaned)
		}
		plain.Reset()
	}
	inQuote, esc := false, false
	for i := 0; i < len(body); i++ {
		ch := body[i]
		if inQuote {
			out.WriteByte(ch)
			if esc {
				esc = false
			} else if ch == '\\' {
				esc = true
			} else if ch == '"' {
				inQuote = false
			}
			continue
		}
		if ch == '"' {
			flush()
			if out.Len() > 0 {
				out.WriteByte(' ')
			}
			out.WriteByte(ch)
			inQuote = true
			continue
		}
		plain.WriteByte(ch)
	}
	flush()
	return strings.TrimSpace(out.String())
}

// Prepare a compact, diffusion-friendly direction while keeping every
// user-authored shot override, camera choice, pause, beat, and verbatim line.
func renderDirection(direction string) string {
	if direction == "" {
		return ""
	}
	lines := strings.Split(direction, "\n")
	type shotRow struct {
		idx     int
		span    string
		cleaned string
	}
	var shots []shotRow
	hasOverride := false
	hasAutoTelemetry := false
	for i, line := range lines {
		m := shotHeaderRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		span := m[1]
		rest := strings.TrimSpace(m[2])
		beforeSpeech, speech, hasSpeech := strings.Cut(rest, "Spoken words (verbatim):")
		cleanedBefore := stripAutoTelemetryOutsideQuotes(beforeSpeech)
		if cleanedBefore != strings.TrimSpace(beforeSpeech) {
			hasAutoTelemetry = true
		}
		cleaned := cleanedBefore
		if hasSpeech {
			if cleaned != "" {
				cleaned += " "
			}
			cleaned += "Spoken words (verbatim):" + speech
		}
		cleaned = strings.TrimSpace(cleaned)
		if cleaned != "" {
			hasOverride = true
		}
		shots = append(shots, shotRow{idx: i, span: span, cleaned: cleaned})
	}
	if !hasAutoTelemetry {
		return direction
	}
	var out []string
	shotByIdx := make(map[int]shotRow, len(shots))
	for _, s := range shots {
		shotByIdx[s.idx] = s
	}
	emittedCuts := false
	for i, line := range lines {
		if line == plannerShotMetaLine {
			if hasOverride {
				out = append(out, "Shot overrides win. Time lists use this clip’s clock. Never speak stage directions.")
			}
			continue
		}
		if s, ok := shotByIdx[i]; ok {
			if !hasOverride {
				if !emittedCuts {
					spans := make([]string, 0, len(shots))
					for _, row := range shots {
						spans = append(spans, row.span)
					}
					label := "Shot cuts: "
					if len(spans) == 1 {
						label = "Shot timing: "
					}
					out = append(out, label+strings.Join(spans, ", ")+".")
					emittedCuts = true
				}
				continue
			}
			prefix, _, _ := strings.Cut(line, "]:")
			if s.cleaned == "" {
				out = append(out, prefix+"].")
			} else {
				out = append(out, prefix+"]: "+s.cleaned)
			}
			continue
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

func (roles videoSources) roleTagList(role, tag string) string {
	var tags []string
	for i, r := range roles {
		if r == role {
			tags = append(tags, fmt.Sprintf("%s %d", tag, i+1))
		}
	}
	return strings.Join(tags, ", ")
}

// The product is itself the lead's wardrobe. Compact labels also leave space
// for the longest allowed opening shot and its visible garment details.
var garmentSourceLabels = map[string]string{
	"product":    "PRODUCT garment. Match all views of this item. Ignore any wearer or mannequin",
	"outfit":     "WARDROBE only for complementary pieces. Keep the product fully visible and unchanged",
	"presenter":  "PRESENTER only. All views show one lead. Match face, build and complexion. Ignore clothing and other wearers",
	"supporting": "SUPPORTING ACTOR only. Stay distinct. Appear only in assigned shots (default: opening only). Never wear the product",
}

func sourceLabel(role string, wear, directed bool) string {
	if role == "supporting" && directed {
		return "SUPPORTING ACTOR only. Match this person only where a second actor is visible in the corresponding source frames. No extra entrances. Keep off-camera replies off camera. Never wear the product or swap identities"
	}
	if wear && garmentSourceLabels[role] != "" {
		return garmentSourceLabels[role]
	}
	return videoSourceLabels[role]
}

var (
	ErrVideoSourceOrder      = errors.New("请为每个来源连接一张不同的参考图，并检查图片顺序")
	ErrVideoContinuity       = errors.New("无法确认统一参考图与商品一致，已停止生成视频。请检查商品图和统一参考图")
	ErrVideoLook             = errors.New("试穿定妆图与商品的一致性未能确认，已停止生成视频。请检查商品图和定妆图")
	errVideoSourceLimit      = errors.New("参考图超出模型上限，请更换模型或减少参考图")
	errVideoSourceImage      = errors.New("参考图读取失败，请重新选择素材")
	errVideoSourceClip       = errors.New("当前模型不支持参考视频，请更换模型或使用首帧模式")
	errVideoBillingReference = errors.New("视频分析缺少计费凭据，请联系管理员检查模型服务配置")
	errVideoSourceStyle      = errors.New("无法拆解参考视频，请检查视频文件后重试")
	errVideoDirectionLength  = errors.New("分镜内容过长，请缩短镜头动作或口播台词")
)

// Legacy graphs have no CSV and retain their original multi-view behavior.
func parseVideoSources(args map[string]any, count int) (videoSources, error) {
	if direction := strArg(args, "direction"); utf8.RuneCountInString(direction) > 5500 ||
		utf8.RuneCountInString(openingDirection(direction)) > 3800 {
		return nil, errVideoDirectionLength
	}
	if _, ok := args["reference_roles"].(string); !ok && args["reference_roles"] != nil {
		return nil, ErrVideoSourceOrder
	}
	raw := strArg(args, "reference_roles")
	if raw == "" {
		return nil, nil
	}
	roles := strings.Split(raw, ",")
	if len(roles) > MaxVideoSources {
		return nil, errVideoSourceLimit
	}
	beforeState := strings.EqualFold(strArg(args, "product_state"), "before")
	if len(roles) != count || (!beforeState && strings.TrimSpace(roles[0]) != "product") {
		return nil, ErrVideoSourceOrder
	}
	seen := map[string]bool{}
	for i, role := range roles {
		role = strings.TrimSpace(role)
		if videoSourceLabels[role] == "" ||
			(beforeState && (role == "product" || role == "look")) ||
			role == "composition" && i != len(roles)-1 && !(i == len(roles)-2 && roles[i+1] == "supporting" && seen["presenter"]) ||
			(role == "look" || role == "continuity") && (!beforeState && (i == 0 || roles[i-1] != "product") || beforeState && i != 0) ||
			seen[role] && (roles[i-1] != role || (role != "product" && role != "presenter")) ||
			role == "supporting" && (!seen["presenter"] || i != len(roles)-1) {
			return nil, ErrVideoSourceOrder
		}
		roles[i], seen[role] = role, true
	}
	return roles, nil
}

// CheckVideoSources runs before reserving a workflow and again before the
// render. Never silently trim a numbered source, even if the model changed.
func CheckVideoSources(tool string, args map[string]any, count int, catalog []rustai.ModelInfo) error {
	interval, err := parseVideoInterval(args)
	if err != nil {
		return err
	}
	roles, err := parseVideoSources(args, count)
	if err != nil {
		return err
	}
	model := strArg(args, "model")
	if tool == "generate_video" && interval != nil {
		for _, m := range catalog {
			if m.Modality == "video" && (m.Code == model || m.ID == model) && m.MaxReferenceVideoSeconds > 0 && interval.seconds() > float64(m.MaxReferenceVideoSeconds) {
				return errVideoInterval
			}
		}
	}
	return roles.checkCapacity(tool, model, catalog)
}

func (roles videoSources) checkCapacity(tool, model string, catalog []rustai.ModelInfo) error {
	if len(roles) == 0 {
		return nil
	}
	if tool != "generate_image" && slices.Contains(roles, "composition") {
		return ErrVideoSourceOrder
	}
	switch tool {
	case "generate_image":
		if slices.Contains(roles, "look") || slices.Contains(roles, "continuity") {
			return ErrVideoSourceOrder
		}
		if m := imageLine(catalog, model); m.MaxRefs > 0 && len(roles) > m.MaxRefs {
			return errVideoSourceLimit
		}
	case "generate_video":
		for _, m := range catalog {
			if m.Modality != "video" || (m.Code != model && m.ID != model) {
				continue
			}
			if m.MaxReferenceVideos < 1 {
				return errVideoSourceClip
			}
			if !m.MaxRefsUnknown && len(roles) > m.MaxRefs {
				return errVideoSourceLimit
			}
			break
		}
	}
	return nil
}

const (
	visualSourceHeader = "Visual source assignments:\n"
	castSpecLimit      = 512
)

// Remove the old assignments before adding any timing instructions. A
// rerun can change both the model's tag syntax and the authorized cast.
func withoutVisualSources(prompt string) string {
	if prev, ok := strings.CutPrefix(prompt, visualSourceHeader); ok {
		if _, rest, ok := strings.Cut(prev, "\n\n"); ok {
			return rest
		}
	}
	return prompt
}

func (roles videoSources) bind(prompt, model string, video bool) string {
	return roles.bindCast(prompt, model, video, nil)
}

// Builder for both the planner's numbered sources and the actual render.
// Only the latter gets identity notes from the current authorized references.
func (roles videoSources) bindCast(prompt, model string, video bool, people []refPerson) string {
	return roles.bindCastMode(prompt, model, video, people, false)
}

func (roles videoSources) bindCastMode(prompt, model string, video bool, people []refPerson, directed bool) string {
	if len(roles) == 0 {
		return prompt
	}
	prompt = withoutVisualSources(prompt)
	beforeState := !slices.Contains(roles, "product")
	wear := !beforeState && wearsVideoGarment(prompt)
	if wear && video {
		// Rebind the old analysis on retries as well as new plans.
		prompt = wearingDirection(prompt)
	}
	var b strings.Builder
	b.WriteString(visualSourceHeader)
	composed := slices.Contains(roles, "composition")
	directorStill := directed && video && slices.Contains(roles, "continuity")
	if !beforeState && (composed || directorStill) && isWigPrompt(prompt) {
		b.WriteString(directorHairRule + "\n")
	}
	tag := "Image"
	limit := 5000
	if video {
		limit = 10000
		lowModel := strings.ToLower(model)
		if strings.Contains(lowModel, "kling") {
			// Kling video APIs strictly reject prompts exceeding 2500 characters.
			limit = 2400
		}
		clip := "@Video 1"
		tag = "@Image"
		if strings.Contains(lowModel, "minimax") {
			clip, tag = "reference video 1", "reference image"
		}
		if still := roles.roleTagList("continuity", tag); still != "" {
			if beforeState {
				fmt.Fprintf(&b, "Use %s for the lead's bare-faced or minimal-makeup casual before-transformation appearance, plain everyday clothing and recurring room. Do not introduce any glam outfit or featured product in this pre-reveal segment.\n", still)
			} else {
				fmt.Fprintf(&b, "Use %s for appearance in every shot, including after a turn or occlusion. Its styling and recurring environment override the clip. Follow explicit location changes.\n", still)
			}
		}
		switch {
		case beforeState:
			fmt.Fprintf(&b, "%s sets shot timing, camera path, poses and casual gestures. Match the room, lighting and relaxed pre-transformation setup. Keep the lead in plain everyday clothing without copying cartoon prints, brand logos or text from the clip.\n", clip)
		case wear:
			prod := roles.roleTagList("product", tag)
			if look := roles.roleTagList("look", tag); look != "" {
				fmt.Fprintf(&b, "Start already dressed as in %s. PRODUCT photos override any differences in the fitting photo.\n", look)
			}
			fmt.Fprintf(&b, "The lead wears the exact garment from %s in every shot. Match its silhouette, straps or sleeves, exposed skin, colors, trim and hem. %s\n", prod, wearingContinuity)
			guide := "The neutral gray guide"
			if directorStill {
				guide = "The motion footage"
			}
			fmt.Fprintf(&b, "%s sets shot timing, camera path, poses, hand movements and prop handling. Keep the original action, framing, setting and light of each shot unless explicitly directed otherwise. %s supplies no wardrobe or identity. Render sharp, natural colors.\n", clip, guide)
		case !videoAllowsWardrobe(prompt):
			fmt.Fprintf(&b, "%s sets shot timing, action and camera movement. Match each shot's setting and light unless overridden. Respect the restrictions on visible people.\n", clip)
		case slices.Contains(roles, "outfit") || strings.Contains("\n"+prompt, "\nOutfit: "):
			if outfitTags := roles.roleTagList("outfit", tag); outfitTags != "" {
				fmt.Fprintf(&b, "%s sets shot timing, action and camera movement. Match each shot's setting and light unless overridden. Dress the lead in the specified outfit from %s instead of the clip's clothes.\n", clip, outfitTags)
			} else {
				fmt.Fprintf(&b, "%s sets shot timing, action and camera movement. Match each shot's setting and light unless overridden. Dress the lead in the specified outfit instead of the clip's clothes.\n", clip)
			}
		default:
			fmt.Fprintf(&b, "%s sets shot timing, action and camera movement. Match each shot's setting and light unless overridden. If the product is clothing, replace the original clothes on the lead with that item. Otherwise keep the wardrobe unless directed to change it.\n", clip)
		}
	}
	for i, role := range roles {
		if i > 0 && role == roles[i-1] {
			fmt.Fprintf(&b, ", %s %d", tag, i+1)
		} else {
			fmt.Fprintf(&b, "%s %d", tag, i+1)
		}
		if i+1 == len(roles) || roles[i+1] != role {
			label := sourceLabel(role, wear, directed || composed)
			if role == "continuation" {
				label = "PREVIOUS TAKE. At the opening instant continue this pose, gaze, hand contact, product state and framing. Keep moving immediately in the direction and rhythm of the video. No repeated action, still hold or dissolve. Preserve the designated cast and product"
			}
			fmt.Fprintf(&b, ": %s.\n", label)
		}
	}
	// The shot directions and dialogue are already in the prompt. Fit notes
	// into the remaining space without reducing the user's shot list.
	room := limit - utf8.RuneCountInString(b.String()) - 1
	if utf8.RuneCountInString(prompt) > room {
		// When targeting strict-cap models (e.g. Kling 2500 chars), drop duplicated
		// planner boilerplate before truncating the actual timed shot descriptions.
		if video && limit <= 2500 {
			prompt = compactPromptForLimit(prompt, room)
		}
		if utf8.RuneCountInString(prompt) > room {
			prompt = truncateText(prompt, room-1)
		}
	}
	b.WriteString(roles.castNotes(people, room-utf8.RuneCountInString(prompt)))
	return b.String() + "\n" + prompt
}

// compactPromptForLimit removes duplicated planner preamble lines (already
// expressed in the visual source header above) so strict-cap video APIs such as
// Kling (2500 chars) keep the complete timed shot descriptions.
func compactPromptForLimit(prompt string, room int) string {
	if utf8.RuneCountInString(prompt) <= room {
		return prompt
	}
	dropPrefixes := []string{
		"Match this real-time reference interval beat for beat:",
		"Match the reference shot sequence within the target duration:",
		"Presenter: Use an original presenter",
		"Motion cues (viewer coordinates",
	}
	var kept []string
	for _, line := range strings.Split(prompt, "\n") {
		trim := strings.TrimSpace(line)
		skip := false
		for _, p := range dropPrefixes {
			if strings.HasPrefix(trim, p) {
				skip = true
				break
			}
		}
		if !skip {
			kept = append(kept, line)
		}
	}
	out := strings.TrimSpace(strings.Join(kept, "\n"))
	if utf8.RuneCountInString(out) <= room {
		return out
	}
	// If still over budget, trim the duplicated wearingState boilerplate line
	// (the Visual source assignments header already enforces garment swap).
	var tighter []string
	for _, line := range kept {
		if strings.HasPrefix(strings.TrimSpace(line), wearGarmentPrefix) {
			if idx := strings.Index(line, "Product details:"); idx >= 0 {
				tighter = append(tighter, strings.TrimSpace(line[idx:]))
				continue
			}
		}
		tighter = append(tighter, line)
	}
	return strings.TrimSpace(strings.Join(tighter, "\n"))
}

// Each cast role is one contiguous run of images. Only bind talent data at
// the matching wire indices. A product, outfit or scene may also show faces.
func (roles videoSources) castNotes(people []refPerson, room int) string {
	if len(people) != len(roles) {
		return ""
	}
	var notes []string
	for _, role := range []string{"presenter", "supporting"} {
		var views []string
		var spec string
		for i, p := range people {
			if roles[i] != role || p.group == "" {
				continue
			}
			if view := viewLabel(p.view); view != "" {
				views = append(views, view)
			}
			if spec == "" {
				spec = strings.Join(strings.Fields(p.identity), " ")
			}
		}
		if spec == "" && len(views) == 0 {
			continue
		}
		note := strings.ToUpper(role)
		if len(views) > 0 {
			note += " (" + strings.Join(views, ", ") + ")"
		}
		if spec != "" {
			spec = plannedMediaTag.ReplaceAllString(spec, "the assigned photo")
			note += " traits (photos take priority): " + truncateText(spec, castSpecLimit)
		}
		notes = append(notes, note)
	}
	var b strings.Builder
	for i, note := range notes {
		share := room / (len(notes) - i)
		if share < 64 {
			break
		}
		line := truncateText(note, share-2) + "\n"
		b.WriteString(line)
		room -= utf8.RuneCountInString(line)
	}
	return b.String()
}

// Shot descriptions are single lines with JSON-quoted user text. Do not put
// later camera directions or spoken words into the opening still.
func openingDirection(direction string) string {
	lines := strings.Split(direction, "\n")
	for i, line := range lines {
		if strings.HasPrefix(line, "Shot cuts: ") || strings.HasPrefix(line, "Shot timing: ") {
			return strings.TrimSpace(strings.Join(lines[:i], "\n"))
		}
		if strings.HasPrefix(line, "Shot 1 [") {
			lines[i], _, _ = strings.Cut(line, "Spoken words (verbatim):")
			return strings.TrimSpace(strings.Join(lines[:i+1], "\n"))
		}
	}
	return direction
}

// The mock and backup planner have no new script. Only report dialogue the
// director actually supplied, instead of claiming the demo copy will be read.
func directedSpeech(direction string) string {
	return strings.Join(directedLines(direction), "\n")
}

func directedLines(direction string) []string {
	var lines []string
	for _, line := range strings.Split(direction, "\n") {
		if !strings.HasPrefix(line, "Shot ") {
			continue
		}
		_, quoted, ok := strings.Cut(line, "Spoken words (verbatim): ")
		var speech string
		if ok && json.Unmarshal([]byte(strings.TrimSuffix(quoted, ".")), &speech) == nil && speech != "" {
			lines = append(lines, speech)
		}
	}
	return lines
}

// Handwritten dialogue is already present in the shot directions. A planner
// sometimes quotes it again in its own motion or opening prompt.
func omitEchoes(prompt string, lines []string) string {
	for _, line := range lines {
		quoted, _ := json.Marshal(line)
		prompt = strings.ReplaceAll(prompt, string(quoted), "the assigned line")
		// Bare short interjections ("a", "I", "go") can also be ordinary
		// parts of unrelated camera instructions. Only remove quoted instances.
		if utf8.RuneCountInString(line) >= 4 && strings.Contains(prompt, line) {
			phrase := regexp.MustCompile(`(^|[^\pL\pN])` + regexp.QuoteMeta(line) + `($|[^\pL\pN])`)
			prompt = phrase.ReplaceAllString(prompt, "${1}the assigned line${2}")
		}
	}
	return prompt
}

// A planner can still emit sheet indices or video tags, even on I2V. They
// would be dangling or point to the wrong asset in the actual render.
var plannedMediaTag = regexp.MustCompile(`(?i)(?:reference\s+)?@?(?:image|video)\s*#?\d+\b`)

// Keep user-specified construction details ahead of the planner's prose.
// prompts() still removes sheet indices and echoed dialogue, and reserves
// space for the full timed direction before trimming any of these notes.
func withProductNotes(prompt, brief string) string {
	const label = "Product notes (visual only, never spoken): preserve these details over inferred descriptions. Source assignments and timed directions take priority. "
	if prompt == brief {
		return label + prompt
	}
	return label + truncateText(strings.Join(strings.Fields(brief), " "), 4000) + "\n" + prompt
}

func (roles videoSources) prompts(video, still, direction, mode, targetModel string) (string, string) {
	return roles.planPrompts(video, still, direction, mode, targetModel, false)
}

func (roles videoSources) planPrompts(video, still, direction, mode, targetModel string, directed bool) (string, string) {
	if len(roles) == 0 && direction == "" {
		return video, still
	}
	if len(roles) > 0 {
		still = plannedMediaTag.ReplaceAllString(still, "the supplied visual sources")
		if mode == "first_frame" {
			video = plannedMediaTag.ReplaceAllString(video, "the opening frame")
		} else {
			video = plannedMediaTag.ReplaceAllString(video, "the supplied visual sources")
		}
	}
	// Reserve room for bindings and the motion / delivery suffix. Only trim
	// generated elaboration, never the user's timed shots or exact dialogue.
	if direction != "" {
		// Reserve one description per actor, regardless of the number of
		// portrait angles. The I2V motion prompt has no numbered cast.
		videoBudget, stillBudget := 8500, 3950
		for _, role := range []string{"presenter", "supporting"} {
			if slices.Contains(roles, role) {
				stillBudget -= castSpecLimit + 96
				if mode != "first_frame" {
					videoBudget -= castSpecLimit + 96
				}
			}
		}
		opening := openingDirection(direction)
		lines := directedLines(direction)
		video = omitEchoes(video, lines)
		still = omitEchoes(still, lines)
		video = direction + "\n" + truncateText(video, max(0, videoBudget-utf8.RuneCountInString(direction)))
		still = opening + "\n" + truncateText(openingDirection(still), max(0, stillBudget-utf8.RuneCountInString(opening)))
	}
	if mode == "first_frame" {
		if len(roles) > 0 && roles[len(roles)-1] == "supporting" {
			video = "Keep lead and supporting identities separate. Show the supporting actor only in assigned shots (default: opening only). Allow continued off-camera speech without moving the lead's lips. Only the lead wears the product.\n" + video
		}
		video = "Start from the opening frame. Keep product and cast consistent across cuts. Follow the planned changes in setting, framing and action at each cut.\n" + video
	} else {
		video = roles.bindCastMode(video, targetModel, true, nil, directed)
	}
	return video, roles.bindCastMode(still, "", false, nil, directed)
}
