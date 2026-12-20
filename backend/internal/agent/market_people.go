package agent

import (
	"fmt"
	"strings"
)

// An app may receive several views of the same person from the talent library.
// The market prompts number every input, so name the numbers that are that
// one person and add the identity text the library keeps for them.
type refPerson struct {
	group, view, identity string
}

// refPeople reports, per reference, the talent it shows (nil when none does).
func refPeople(req *StreamRequest, refs []resolvedRef) []refPerson {
	if req == nil {
		return nil
	}
	out := make([]refPerson, len(refs))
	found := false
	for i, r := range refs {
		if ref := req.refByID(r.ID); ref != nil && ref.Group != "" && ref.TalentID.Int64() > 0 {
			out[i] = refPerson{ref.Group, ref.View, ref.identity}
			found = true
		}
	}
	if !found {
		return nil
	}
	return out
}

// laterView: reference i is another view of a person an earlier reference introduced.
func laterView(people []refPerson, i int) bool {
	if i >= len(people) || people[i].group == "" {
		return false
	}
	for _, p := range people[:i] {
		if p.group == people[i].group {
			return true
		}
	}
	return false
}

var viewNamesZh = map[string]string{
	"front": "正面", "3q_left": "左 3/4 侧", "3q_right": "右 3/4 侧", "profile_left": "左侧面", "profile_right": "右侧面",
	"full_body": "全身", "face_closeup": "面部特写", "smile": "微笑", "back": "背面", "source_photo": "原始照片",
}

// talentNotes groups each person's image numbers, viewpoints and identity traits on a single line.
func talentNotes(people []refPerson) string {
	var order []string
	nums := map[string][]string{}
	views := map[string][]string{}
	identity := map[string]string{}
	for i, p := range people {
		if p.group == "" {
			continue
		}
		if _, ok := nums[p.group]; !ok {
			order = append(order, p.group)
		}
		nums[p.group] = append(nums[p.group], fmt.Sprintf("图%d", i+1))
		if v := viewNamesZh[p.view]; v != "" {
			views[p.group] = append(views[p.group], v)
		}
		if identity[p.group] == "" {
			identity[p.group] = strings.TrimSpace(p.identity)
		}
	}
	lines := make([]string, 0, len(order))
	for _, g := range order {
		line := strings.Join(nums[g], "、") + " 是指定模特"
		if len(nums[g]) > 1 {
			line = strings.Join(nums[g], "、") + " 是同一位模特的不同角度，不是多个人"
		}
		if len(views[g]) > 0 {
			line += "（" + strings.Join(views[g], "、") + "）"
		}
		line += "：按这几张锁定脸型、五官、肤色、年龄感和体型；服装、商品和背景以本次要求为准。"
		if s := identity[g]; s != "" {
			line += "人物特征：" + s
		}
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}

// withTalentNotes appends the talent lines to a binding.
func withTalentNotes(binding string, people []refPerson) string {
	if notes := talentNotes(people); notes != "" {
		return binding + "\n" + notes
	}
	return binding
}
