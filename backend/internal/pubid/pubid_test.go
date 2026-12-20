package pubid

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"
)

var shape = regexp.MustCompile(`^[0-9A-Za-z]{9}$`)

func TestRoundTrip(t *testing.T) {
	SetKey("test-key")
	ids := []int64{1, 2, 3, 7, 42, 999, 1000, 65535, 1 << 24, 1<<24 + 1, 123456789, 1<<40 + 17, Max - 1}
	for i := int64(1); i < 3000; i++ {
		ids = append(ids, i)
	}
	seen := map[string]int64{}
	for _, id := range ids {
		s := Encode(id)
		if !shape.MatchString(s) {
			t.Fatalf("Encode(%d) = %q, want 9 base62 chars", id, s)
		}
		if prev, dup := seen[s]; dup && prev != id {
			t.Fatalf("collision: %d and %d both encode to %s", prev, id, s)
		}
		seen[s] = id
		got, ok := Decode(s)
		if !ok || got != id {
			t.Fatalf("Decode(Encode(%d)=%s) = %d, %v", id, s, got, ok)
		}
		if got, ok := Parse(s); !ok || got != id {
			t.Fatalf("Parse(%s) = %d, %v", s, got, ok)
		}
	}
	for _, bad := range []int64{0, -1, Max, Max + 5} {
		if s := Encode(bad); s != "" {
			t.Fatalf("Encode(%d) = %q, want empty", bad, s)
		}
	}
}

func TestNonSequential(t *testing.T) {
	SetKey("test-key")
	// Consecutive ids share no long prefix / suffix and the leading character varies.
	leading := map[byte]bool{}
	samePrefix := 0
	for id := int64(1); id <= 500; id++ {
		a, b := Encode(id), Encode(id+1)
		leading[a[0]] = true
		if a[:4] == b[:4] || a[5:] == b[5:] {
			samePrefix++
		}
		if diff := charDiff(a, b); diff < 4 {
			t.Fatalf("ids %d and %d encode too similarly: %s %s", id, id+1, a, b)
		}
	}
	if samePrefix > 2 {
		t.Fatalf("%d consecutive pairs share a 4-char prefix or suffix", samePrefix)
	}
	if len(leading) < 20 {
		t.Fatalf("leading character takes only %d values", len(leading))
	}
}

func charDiff(a, b string) int {
	n := 0
	for i := range a {
		if a[i] != b[i] {
			n++
		}
	}
	return n
}

func TestKeyChangesMapping(t *testing.T) {
	SetKey("key-one")
	a := Encode(12345)
	SetKey("key-two")
	b := Encode(12345)
	if a == b {
		t.Fatalf("different keys produced the same public id %s", a)
	}
	if id, ok := Decode(a); ok && id == 12345 {
		t.Fatalf("hash from key-one decoded under key-two")
	}
	SetKey("key-one")
	if id, ok := Decode(a); !ok || id != 12345 {
		t.Fatalf("Decode under original key = %d %v", id, ok)
	}
}

func TestDecodeRejects(t *testing.T) {
	SetKey("test-key")
	good := Encode(77)
	for _, s := range []string{"", "abc", "12345678", "1234567890", "abc-def_g", "zzzzzzzzz", good + "x", " " + good[1:], "ÄÄÄÄ"} {
		if id, ok := Decode(s); ok {
			t.Fatalf("Decode(%q) = %d, want reject", s, id)
		}
	}
	// Non-canonical lane: most single-character changes must be rejected.
	accepted := 0
	for i := 0; i < Len; i++ {
		for _, c := range []byte(alphabet) {
			if c == good[i] {
				continue
			}
			b := []byte(good)
			b[i] = c
			if _, ok := Decode(string(b)); ok {
				accepted++
			}
		}
	}
	if accepted > Len*61/10 {
		t.Fatalf("%d of %d one-character mutations decode", accepted, Len*61)
	}
}

func TestParseLegacy(t *testing.T) {
	SetKey("test-key")
	cases := map[string]int64{"1": 1, "42": 42, " 17 ": 17, "12345678": 12345678, "1234567890": 1234567890, "999999999999999": 999999999999999}
	for in, want := range cases {
		if got, ok := Parse(in); !ok || got != want {
			t.Fatalf("Parse(%q) = %d %v, want %d", in, got, ok, want)
		}
	}
	for _, bad := range []string{"", "0", "-3", "1.5", "1e5", "abc", "1234567890123456", "12a"} {
		if got, ok := Parse(bad); ok {
			t.Fatalf("Parse(%q) = %d, want reject", bad, got)
		}
	}
	// A 9-digit string is a hash, not a legacy number.
	if got, ok := Parse("123456789"); ok && got == 123456789 {
		t.Fatalf("9-digit string parsed as legacy id")
	}
}

func TestFromAny(t *testing.T) {
	SetKey("test-key")
	h := Encode(31)
	cases := []struct {
		in   any
		want int64
	}{
		{float64(31), 31}, {31, 31}, {int64(31), 31}, {json.Number("31"), 31}, {"31", 31}, {h, 31}, {json.Number(h), 31},
		{ID(31), 31}, {float64(1.5), 0}, {float64(-2), 0}, {"", 0}, {nil, 0}, {true, 0}, {"nope", 0}, {map[string]any{}, 0},
	}
	for _, c := range cases {
		if got := FromAny(c.in); got != c.want {
			t.Fatalf("FromAny(%#v) = %d, want %d", c.in, got, c.want)
		}
	}
}

func TestIDJSON(t *testing.T) {
	SetKey("test-key")
	type body struct {
		ProjectID ID   `json:"project_id"`
		TalentID  ID   `json:"talent_id,omitempty"`
		IDs       []ID `json:"ids"`
	}
	out, err := json.Marshal(body{ProjectID: 5, IDs: []ID{6, 7}})
	if err != nil {
		t.Fatal(err)
	}
	s := string(out)
	if strings.Contains(s, ":5") || !strings.Contains(s, `"project_id":"`+Encode(5)+`"`) || !strings.Contains(s, Encode(7)) {
		t.Fatalf("marshal = %s", s)
	}
	if strings.Contains(s, "talent_id") {
		t.Fatalf("omitempty zero id should be omitted: %s", s)
	}
	zero, _ := json.Marshal(struct {
		A ID `json:"a"`
	}{})
	if string(zero) != `{"a":null}` {
		t.Fatalf("zero id = %s", zero)
	}

	for in, want := range map[string]int64{
		`{"project_id":"` + Encode(5) + `"}`: 5,
		`{"project_id":"5"}`:                 5,
		`{"project_id":5}`:                   5,
		`{"project_id":null}`:                0,
		`{"project_id":""}`:                  0,
		`{"project_id":0}`:                   0,
	} {
		var b body
		if err := json.Unmarshal([]byte(in), &b); err != nil || int64(b.ProjectID) != want {
			t.Fatalf("unmarshal %s = %d, %v; want %d", in, b.ProjectID, err, want)
		}
	}
	for _, in := range []string{`{"project_id":"junk"}`, `{"project_id":-4}`, `{"project_id":1.5}`, `{"project_id":true}`} {
		var b body
		if err := json.Unmarshal([]byte(in), &b); err == nil {
			t.Fatalf("unmarshal %s should fail, got %d", in, b.ProjectID)
		}
	}
	var b body
	if err := json.Unmarshal([]byte(`{"ids":["`+Encode(9)+`", 10, "11"]}`), &b); err != nil || len(b.IDs) != 3 || b.IDs[0] != 9 || b.IDs[1] != 10 || b.IDs[2] != 11 {
		t.Fatalf("ids = %v %v", b.IDs, err)
	}
}

func TestDefaultKeyDeterministic(t *testing.T) {
	SetKey("")
	a := Encode(100)
	current.Store(nil)
	b := Encode(100)
	if a != b {
		t.Fatalf("default key not deterministic: %s vs %s", a, b)
	}
}

func TestPublicizeKeys(t *testing.T) {
	SetKey("test-key")
	doc := map[string]any{
		"asset_id": 5.0, "asset_ids": []any{6.0, "7", Encode(8)}, "width": 640.0,
		"nested": []any{map[string]any{"asset_id": json.Number("9"), "id": "n1"}}, "other_id": 3.0,
	}
	PublicizeKeys(doc, "asset_id", "asset_ids")
	b, _ := json.Marshal(doc)
	want := `{"asset_id":"` + Encode(5) + `","asset_ids":["` + Encode(6) + `","` + Encode(7) + `","` + Encode(8) + `"],"nested":[{"asset_id":"` + Encode(9) + `","id":"n1"}],"other_id":3,"width":640}`
	if string(b) != want {
		t.Fatalf("PublicizeKeys = %s\nwant %s", b, want)
	}
}
