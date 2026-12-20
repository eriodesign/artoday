package agent

import "testing"

func TestParseJSONObject(t *testing.T) {
	cases := map[string]string{
		"fenced":         "```json\n{\"subject\":\"a woman\",\"texts\":[]}\n```",
		"trailing note":  "{\"subject\":\"a woman\",\"texts\":[]}\nNote: coordinates are {x,y} in 0-1000.",
		"preface":        "Here is the analysis: {\"subject\":\"a woman\",\"texts\":[]}",
		"raw newline":    "{\"subject\":\"a woman\",\"texts\":[{\"text\":\"NEW\nARRIVAL\",\"box\":[1,2,3,4]}]}",
		"trailing comma": "{\"subject\":\"a woman\",\"texts\":[{\"text\":\"A\",\"box\":[1,2,3,4],},],}",
		"truncated":      "{\"subject\":\"a woman\",\"texts\":[{\"text\":\"A\",\"box\":[1,2,3,4]}",
		"curly quotes":   "{“subject”:“a woman”,“texts”:[]}",
	}
	for name, in := range cases {
		obj, err := parseJSONObject(in)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if obj["subject"] != "a woman" {
			t.Errorf("%s: subject = %v", name, obj["subject"])
		}
	}
	if obj, _ := parseJSONObject(cases["raw newline"]); obj != nil {
		texts := obj["texts"].([]any)
		if texts[0].(map[string]any)["text"] != "NEW\nARRIVAL" {
			t.Errorf("raw newline not preserved: %v", texts[0])
		}
	}
	if _, err := parseJSONObject("I cannot help with that."); err == nil {
		t.Error("plain text should fail")
	}
}
