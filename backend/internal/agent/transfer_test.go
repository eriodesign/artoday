package agent

import "testing"

func TestTransferIntentOrder(t *testing.T) {
	req := &StreamRequest{References: []Reference{
		{ID: "el_a", Label: "图1", Kind: "image", URL: "/storage/a.png"},
		{ID: "el_b", Label: "图5", Kind: "image", URL: "/storage/b.png"},
	}}
	target, ref, ok := transferIntent(req, "圖 5 的假髮換成圖 1 其他不變")
	if !ok || target != "el_b" || ref != "el_a" {
		t.Fatalf("got %q %q %v", target, ref, ok)
	}
	if _, _, ok := transferIntent(req, "画一只猫"); ok {
		t.Fatal("non-transfer text detected as transfer")
	}
	if got := inferTransferAspect("圖 5 的假髮換成圖 1"); got != "hair" {
		t.Fatalf("aspect = %s", got)
	}
}

func TestNormBox(t *testing.T) {
	if b, ok := normBox([]any{100.0, 50.0, 700.0, 900.0}); !ok || b[0] != 0.1 || b[3] != 0.9 {
		t.Fatalf("box %v %v", b, ok)
	}
	if _, ok := normBox([]any{0.0, 0.0, 1000.0, 1000.0}); ok {
		t.Fatal("full-image box should be rejected")
	}
	if _, ok := normBox([]any{1.0, 2.0}); ok {
		t.Fatal("malformed box accepted")
	}
}
