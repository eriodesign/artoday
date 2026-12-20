package agent

import (
	"strings"
	"testing"
)

// Several views of one 模特库 talent are one person in every market binding.
func TestTalentViewsAreOnePersonInMarketBindings(t *testing.T) {
	amara := func(view string) refPerson {
		return refPerson{"talent:abc", view, "Woman in her early 30s, oval face."}
	}
	people := []refPerson{{}, amara("front"), amara("3q_left"), amara("full_body")}

	binding, err := marketBindingFor("product_main", []string{"primary", "model", "model", "model"}, 4, -1, people)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"图3：同一位模特的其他角度", "图2、图3、图4 是同一位模特的不同角度，不是多个人（正面、左 3/4 侧、全身）：按这几张锁定", "人物特征：Woman in her early 30s"} {
		if !strings.Contains(binding, want) {
			t.Fatalf("missing %q in\n%s", want, binding)
		}
	}

	// A storyboard character may now be a talent pack; two different photos are still refused.
	if _, err := marketBindingFor("story_frames", []string{"model", "model"}, 2, -1, people[1:3]); err != nil {
		t.Fatalf("talent views as one character: %v", err)
	}
	if _, err := marketBindingFor("story_frames", []string{"model", "model"}, 2, -1, nil); err == nil {
		t.Fatal("two unrelated character photos must still be refused")
	}

	garment, err := garmentBindingFor([]string{"primary", "model", "model"}, 3, people[:3])
	if err != nil || !strings.Contains(garment, "图2、图3 是同一位模特") || !strings.Contains(garment, "图3：仅辅助同一模特的其他视角") {
		t.Fatalf("garment binding: %v\n%s", err, garment)
	}

	// Plain photos keep the old wording exactly.
	plain, _ := marketBinding("product_main", []string{"primary", "model"}, 2)
	if strings.Contains(plain, "同一位模特") {
		t.Fatalf("a plain model photo is not a talent pack:\n%s", plain)
	}
}

// A talent pack in a model swap is one new model, not three.
func TestModelSwapNamesTalentViewsAsOnePerson(t *testing.T) {
	k := keepTargets["hair_outfit"]
	one := swapPrompt(k, "a model", "", 1, false)
	if !strings.Contains(one, "Image 2 shows the new model") {
		t.Fatalf("single face reference:\n%s", one)
	}
	pack := fillPrompt(k, "a model", "green", 3, false)
	if !strings.Contains(pack, "Images 3–5 show the new model: the SAME person from different angles") {
		t.Fatalf("talent views must read as one person:\n%s", pack)
	}
	if none := swapPrompt(k, "a model", "", 0, false); strings.Contains(none, "shows the new model") {
		t.Fatalf("no face reference, no face line:\n%s", none)
	}
}
