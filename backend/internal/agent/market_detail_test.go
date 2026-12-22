package agent

import (
	"strings"
	"testing"
)

func TestDetailVisualsCheckContentWithoutCopy(t *testing.T) {
	const plan = "【第 1 屏 · 首图】\n文案层：第一张\n字体层：圆体\n场景层：侧光 · 白墙。\n内容层：正面，居中\n" +
		"【第 2 屏 · 替换标题】\n文案层：本屏无文字\n**场景层**：侧光白墙\n**内容层：** 正面 居中\n"
	if err := validateMarketPlan(plan, 2); err != nil {
		t.Fatal(err)
	}
	if err := validateDetailVisuals(plan, 2, nil, true); err == nil || !strings.Contains(err.Error(), "重复") {
		t.Fatalf("copy masked a repeated shot: %v", err)
	}
	if err := validateDetailVisuals(plan, 2, []any{"白底主图", "白底主图"}, true); err != nil {
		t.Fatal(err)
	}
	if err := validateDetailVisuals(plan, 2, nil, false); err != nil {
		t.Fatal(err)
	}
	unique := strings.Replace(plan, "正面 居中", "上方局部裁切", 1)
	if err := validateDetailVisuals(unique, 2, nil, true); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"上方局部裁切", "侧光白墙"} {
		if err := validateDetailVisuals(strings.Replace(unique, text, "...", 1), 2, nil, true); err == nil {
			t.Fatalf("accepted empty %s", text)
		}
	}
}

func TestProductDetailReferencePurposes(t *testing.T) {
	text, err := marketBindingFor("product_detail", []string{"primary", "typography", "wordmark"}, 3, -1, nil)
	if err != nil || !strings.Contains(text, "图2：字体样本") || !strings.Contains(text, "图3：品牌标识原稿") || !strings.Contains(text, "禁止照搬") {
		t.Fatalf("missing reference instructions %q (%v)", text, err)
	}
	if _, err := marketBindingFor("single", []string{"primary", "wordmark"}, 2, -1, nil); err == nil {
		t.Fatal("detail-specific reference accepted in a different workflow")
	}
}
