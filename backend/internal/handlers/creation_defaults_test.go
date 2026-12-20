package handlers

import (
	"creator-backend/internal/config"
	"creator-backend/internal/httpx"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCreationDefaultsValidation(t *testing.T) {
	for _, tc := range []struct {
		raw string
		ok  bool
	}{
		{`{"models":{"image":"google/nano-banana-3/edit","speech":"minimax/speech-2.8-hd","lipsync":"sync/lipsync-3","voice_clone":"minimax/voice-clone","voice_design":"minimax/voice-design","dubbing":"elevenlabs/dubbing-audio"},"nodes":{"generate_image":{"count":3,"raw":false},"qa_check":{"threshold":6.5}}}`, true},
		{`{"models":{},"nodes":{"generate_image":{"count":"3"}}}`, false},
		{`{"models":{},"nodes":{"generate_image":{"prompt":"test"}}}`, false},
		{`{"models":{},"nodes":{"qa_check":{"threshold":6.4}}}`, false},
		{`{"models":{},"nodes":{"qa_check":{"threshold":11}}}`, false},
		{`{"models":{"other":"text"},"nodes":{}}`, false},
		{`{"models":{},"nodes":{"generate_image":{"model":"<svg>"}}}`, false},
		{`{"models":{},"nodes":{"generate_image":{"count":[]}}}`, false},
		{`{"models":{},"nodes":{},"viral_modes":{"direct_edit":{"default_model":"argolink-video-wan-3","allowed_models":["argolink-video-wan-3","argolink-video-magi-2"]},"remake":{"default_model":"sx-minimax-h3-v2"}}}`, true},
		{`{"models":{},"nodes":{},"viral_modes":{"unknown_mode":{"default_model":"argolink-video-wan-3"}}}`, false},
		{`{"models":{},"nodes":{},"viral_modes":{"direct_edit":{"default_model":"argolink-video-magi-2","allowed_models":["argolink-video-wan-3"]}}}`, false},
		{`{"models":{},"nodes":{},"viral_modes":{"direct_edit":{"allowed_models":["argolink-video-wan-3","argolink-video-wan-3"]}}}`, false},
		{`{"models":{},"nodes":{},"viral_modes":{"direct_edit":{"allowed_models":["<bad>"]}}}`, false},
	} {
		var d creationDefaults
		if err := json.Unmarshal([]byte(tc.raw), &d); err != nil || d.valid() != tc.ok {
			t.Errorf("unexpected validation %s", tc.raw)
		}
	}
	var personalWithViral creationDefaults
	if err := json.Unmarshal([]byte(`{"models":{},"nodes":{},"viral_modes":{"direct_edit":{"default_model":"argolink-video-wan-3"}}}`), &personalWithViral); err != nil {
		t.Fatal(err)
	}
	if personalWithViral.validFor(false) {
		t.Fatal("personal defaults must reject viral_modes")
	}
}

func TestCreationAdminFailClosed(t *testing.T) {
	a := &App{Cfg: &config.Config{AuthMode: "mock"}}
	req := httptest.NewRequest("PUT", "/", nil)
	req = req.WithContext(httpx.WithUserID(req.Context(), 1))
	if a.isNodeAdmin(req) {
		t.Fatal("empty allowlist granted administrator")
	}
	a.Cfg.NodeAdminUserIDs = map[int64]bool{1: true}
	if !a.isNodeAdmin(req) {
		t.Fatal("explicit node administrator lost access")
	}
	for _, handler := range []func(http.ResponseWriter, *http.Request){a.saveCreationDefaults(true), a.PlatformEngineKey} {
		w := httptest.NewRecorder()
		handler(w, req)
		if w.Code != 403 {
			t.Errorf("unexpected platform access %d", w.Code)
		}
	}
}
