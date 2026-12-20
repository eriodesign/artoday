package handlers

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestActionReviewEvidence(t *testing.T) {
	shots := []performanceWindow{{Start: 0, End: 2}, {Start: 2, End: 5}}
	review := actionReview{Source: "/storage/ref.mp4", Targets: []actionTarget{{Shot: 1, At: 1, Note: "turn"}, {Shot: 2, At: 3, Note: "raise hand"}}}
	if !review.valid(shots) {
		t.Fatal("valid targets rejected")
	}
	response := `{"checks":[{"index":1,"status":"match","observed_sec":1.6,"evidence":"later turn"},{"index":2,"status":"missing","observed_sec":null,"evidence":"no raised hand"}]}`
	checks, err := review.parse(response, shots)
	if err != nil || checks[0].Status != "drift" || checks[1].Status != "missing" {
		t.Fatalf("%+v %v", checks, err)
	}
	for _, bad := range []string{"{}", strings.Replace(response, "1.6", "2.1", 1), strings.Replace(response, "1.6", "null", 1), strings.Replace(response, "missing", "ok", 1), strings.Replace(response, `"index":2`, `"index":1`, 1)} {
		if _, err := review.parse(bad, shots); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	request, _ := json.Marshal(review.request("vision", "paired", shots, "de"))
	if strings.Contains(string(request), review.Source) || !strings.Contains(string(request), "German") || !strings.Contains(string(request), "LEFT") {
		t.Fatal("unexpected source disclosure or comparison prompt")
	}
	review.Targets[1].At = 1.8
	if review.valid(shots) {
		t.Fatal("accepted event outside shot")
	}
}
