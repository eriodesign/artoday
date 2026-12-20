package rustai

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCatalogRespectsCredential(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := "public"
		if r.URL.Path == "/v1/models" {
			switch r.Header.Get("Authorization") {
			case "Bearer a":
				id = "private-a"
			case "Bearer b":
				id = "private-b"
			default:
				w.WriteHeader(401)
				return
			}
		} else if r.URL.Path != "/v1/public/models" || r.Header.Get("Authorization") != "" {
			t.Error("unexpected path or header")
			w.WriteHeader(400)
			return
		}
		fmt.Fprintf(w, `{"data":[{"id":"%s","modality":"image","pricing":{"per_request_usd":"0.042"}}]}`, id)
	}))
	defer s.Close()
	c := NewClient(s.URL, "")
	for _, tc := range []struct{ k, id string }{{"a", "private-a"}, {"b", "private-b"}, {"", "public"}, {"unknown", "public"}} {
		catalog, err := c.ListModels(context.Background(), tc.k, false)
		if err != nil || len(catalog) != 1 || catalog[0].Code != tc.id || catalog[0].EstimatedUSD != 0.042 {
			t.Fatalf("catalog %+v err %v", catalog, err)
		}
	}
}
