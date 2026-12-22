package mock

import (
	"strings"
	"testing"
)

func TestDetailPlanningStages(t *testing.T) {
	for _, heading := range []string{"你负责商品与需求分析。", "你负责整页美术指导。"} {
		text := reply("", heading+"\n本次张数：5", true, false)
		if strings.Contains(text, "【第") || !strings.HasPrefix(text, "演示模式") {
			t.Fatalf("interim stage leaked a final plan: %s", text)
		}
	}
	text := reply("", "【待审设计草案】\n演示模式。\n本次张数：5", true, false)
	if strings.Count(text, "屏 · 演示") != 5 || !strings.Contains(text, "流程测试样例 5") {
		t.Fatalf("invalid final: %s", text)
	}
}
