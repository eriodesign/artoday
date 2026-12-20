package rustai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestChannelSelectionSurvivesCatalogAndChat(t *testing.T) {
	const official = "deepseek-official-flash"
	const partner = "argolink-text-deepseek-flash"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"deepseek-flash","owned_by":"DeepSeek","modality":"text","code":"deepseek-official-flash","channel":"official"},{"id":"deepseek-flash","owned_by":"DeepSeek","modality":"text","code":"argolink-text-deepseek-flash","channel":"ArgoLink"}]}`)
		case "/v1/chat/completions":
			var request ChatRequest
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
				t.Error(err)
			}
			fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, request.Model)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	client := NewClient(server.URL, "test")
	ctx := context.Background()
	models, err := client.ListModels(ctx, "test", true)
	if err != nil || len(models) != 2 || models[0].Channel != "official" || models[1].Channel != "ArgoLink" {
		t.Fatalf("catalog: %+v %v", models, err)
	}
	for i, want := range []string{official, partner} {
		got, err := client.ChatCompletion(ctx, "test", ChatRequest{Model: models[i].Code}, nil)
		if err != nil || got.Text != want {
			t.Fatalf("wanted %s, got %+v %v", want, got, err)
		}
	}
}
